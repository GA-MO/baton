// @ts-check
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import WebSocket from "ws";
import { finishUnneededSpaces } from "../src/space.js";
import { IDLE_FINISH_MINUTES, clearUserControl, paths, readControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

const E2E_PORT = process.env.BATON_E2E_PORT && Number(process.env.BATON_E2E_PORT) + 2;
const SKIP = E2E_PORT ? false : "set BATON_E2E_PORT to a free port, and the two next ones free, to launch a real Chrome";
const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A form that asks before it is left, the way an admin with unsaved edits does: with a listener, or
 * under /property and /attribute with a string returned from onbeforeunload, set from a script or on
 * <body>. /framed holds the form in an iframe on another site, which Chrome runs in its own process.
 * `?reloadAfter=<ms>` makes it reload itself that long after the last keystroke, as a dev server does
 * after a file save. @param {string} url
 */
const form = (url) => {
  const asks = url.startsWith("/property")
    ? `onbeforeunload = () => "unsaved";`
    : url.startsWith("/attribute")
      ? ""
      : `addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; });`;
  return `<!doctype html><title>form</title><body${url.startsWith("/attribute") ? ` onbeforeunload="return 'unsaved'"` : ""}>
<input id=name aria-label=Name><a href="/?next">Next</a>
<script>
${asks}
const after = Number(new URLSearchParams(location.search).get("reloadAfter"));
if (after) document.getElementById("name").addEventListener("input", () => { clearTimeout(window.t); window.t = setTimeout(() => location.reload(), after); });
</script>`;
};

/** A scratch agent Chrome on E2E_PORT, the form page, and the CLI. */
async function fixture() {
  const home = tempDir("baton-unload-");
  const env = { ...process.env, BATON_HOME: home, BATON_PORT: String(E2E_PORT), BATON_NOTIFY: "off" };
  /** @type {string[]} */
  const loads = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(404).end();
    loads.push(req.url ?? "");
    const other = `http://localhost:${/** @type {net.AddressInfo} */ (server.address()).port}`;
    res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/framed" ? `<title>framed</title><iframe src="${other}/in-frame"></iframe>` : form(req.url ?? "/"));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const site = `http://127.0.0.1:${/** @type {net.AddressInfo} */ (server.address()).port}`;
  /** @param {string} code @returns {Promise<{ status: number, stdout: string, stderr: string, ms: number }>} */
  const run = (code) => {
    const started = Date.now();
    return new Promise((resolve) =>
      execFile(process.execPath, [BIN, "run", "--timeout", "40000", "-e", code], { env, encoding: "utf8" }, (err, stdout, stderr) =>
        resolve({ status: err ? Number(/** @type {any} */ (err).code) : 0, stdout, stderr, ms: Date.now() - started }),
      ),
    );
  };
  const targets = async () => /** @type {{ id: string, type: string, url: string, webSocketDebuggerUrl: string }[]} */ (await (await fetch(`http://127.0.0.1:${E2E_PORT}/json/list`)).json()).filter((t) => t.type === "page");
  /** A run that keeps going in the background, such as one waiting in requestHelp. @param {string} code */
  const runInBackground = (code) => {
    const child = spawn(process.execPath, [BIN, "run", "--timeout", "40000", "-e", code], { env });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stdout += d));
    return {
      output: () => stdout,
      /** @type {Promise<number | null>} */
      exited: new Promise((resolve) => child.on("exit", resolve)),
    };
  };
  /** @param {number} id @param {string} action */
  const space = (id, action) =>
    new Promise((resolve) => execFile(process.execPath, [BIN, "space", String(id), action], { env, encoding: "utf8" }, (err, stdout, stderr) => resolve({ status: err ? Number(/** @type {any} */ (err).code) : 0, stdout, stderr })));
  return {
    home,
    site,
    loads,
    run,
    runInBackground,
    space,
    targets,
    start: () => new Promise((resolve) => execFile(process.execPath, [BIN, "start"], { env }, resolve)),
    cleanup: async () => {
      // A tab stuck behind Chrome's dialog would hold up Browser.close; closing it from outside does not wait for it.
      for (const t of await targets().catch(() => [])) await fetch(`http://127.0.0.1:${E2E_PORT}/json/close/${t.id}`).catch(() => {});
      await new Promise((resolve) => execFile(process.execPath, [BIN, "stop"], { env }, resolve));
      await new Promise((r) => server.close(r));
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Waits until `ok()` holds, for up to `ms`. @param {() => boolean | Promise<boolean>} ok @param {number} ms */
async function until(ok, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return ok();
}

/** A CDP connection to one tab. @param {string} wsUrl */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.once("open", r));
  let id = 0;
  /** @type {(m: any) => void} */
  let onEvent = () => {};
  /** @type {Map<number, (m: any) => void>} */
  const waiting = new Map();
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    if (m.id) waiting.get(m.id)?.(m);
    else onEvent(m);
  });
  return {
    /** @param {string} method @param {object} [params] @returns {Promise<any>} */
    send: (method, params = {}) => new Promise((resolve) => (waiting.set(++id, resolve), ws.send(JSON.stringify({ id, method, params })))),
    /** @param {(m: any) => void} fn */
    events: (fn) => void (onEvent = fn),
    close: () => ws.close(),
  };
}

/**
 * What a page does when asked to reload over its own connection, outside any run: a dialog Chrome
 * reports, or the new document. @param {string} wsUrl
 * @returns {Promise<{ dialog?: string, reloaded?: boolean }>}
 */
async function reloadOutsideRun(wsUrl) {
  const tab = await connect(wsUrl);
  /** @type {Promise<{ dialog?: string, reloaded?: boolean }>} */
  const outcome = new Promise((resolve) => {
    tab.events((m) => {
      if (m.method === "Page.javascriptDialogOpening") {
        tab.send("Page.handleJavaScriptDialog", { accept: true });
        resolve({ dialog: m.params.type });
      }
      if (m.method === "Page.loadEventFired") resolve({ reloaded: true });
    });
    setTimeout(() => resolve({}), 5000);
  });
  await tab.send("Page.enable");
  tab.send("Runtime.evaluate", { expression: "location.reload()" });
  const r = await outcome;
  tab.close();
  return r;
}

test("a page the agent left with unsaved input reloads itself after the run without Chrome's dialog, and the next run connects at once", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const first = await f.run(`const t = await taskSpace("dirty"); const p = t.page("p1"); await p.goto("${f.site}/?reloadAfter=1500"); await p.fill("#name", "unsaved"); console.log(t.spaceId);`);
    assert.equal(first.status, 0, first.stderr);
    const space = first.stdout.trim();
    assert.ok(await until(() => f.loads.length === 2, 8000), `the page reloaded itself after the run (loads: ${f.loads.join(", ")})`);

    const next = await f.run(`const back = await takeOverTaskSpace(${space}); console.log(await back.page("p1").url()); await back.finish();`);
    assert.equal(next.status, 0, next.stderr);
    assert.ok(next.ms < 8_000, `the next run connected and finished in ${next.ms} ms`);
    assert.equal(next.stdout.trim(), `${f.site}/?reloadAfter=1500`);
  } finally {
    await f.cleanup();
  }
});

test("goto, reload, click and close leave a dirty agent page without a dialog, and nothing is left for Chrome to ask after the script", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const r = await f.run(`
      const t = await taskSpace("leave");
      const p = t.page("p1");
      await p.goto("${f.site}/a");
      await p.fill("#name", "x");
      const goto = await p.goto("${f.site}/b");
      await p.fill("#name", "x");
      const reload = await p.reload();
      await p.fill("#name", "x");
      const click = await p.click("text=Next");
      const asked = [];
      for (const how of ["property", "attribute"]) {
        await p.goto("${f.site}/" + how);
        await p.fill("#name", "x");
        asked.push((await p.goto("${f.site}/left-" + how)).dialog);
      }
      await p.goto("${f.site}/framed");
      await p.fill(/textbox "Name" \\[(@e\\d+)\\]/.exec(await p.snapshot())[1], "x");
      asked.push((await p.goto("${f.site}/left-framed")).dialog);
      const p2 = await t.newPage();
      await p2.goto("${f.site}/c");
      await p2.fill("#name", "x");
      await p2.close();
      await p.fill("#name", "left dirty");
      console.log(JSON.stringify({ goto, reload, click, asked, url: await p.url(), pages: (await t.pages()).map((pg) => pg.label) }));
    `);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    for (const k of ["goto", "reload", "click"]) assert.equal(out[k].dialog, undefined, `${k} raised no dialog: ${JSON.stringify(out[k])}`);
    assert.deepEqual(out.asked, [null, null, null], "nor when onbeforeunload returns a string, or the form is in another site's iframe");
    assert.equal(out.url, `${f.site}/left-framed`);
    assert.deepEqual(out.pages, ["p1"]);
    assert.deepEqual(f.loads, ["/a", "/b", "/b", "/?next", "/property", "/left-property", "/attribute", "/left-attribute", "/framed", "/in-frame", "/left-framed", "/c"], "every navigation reached the site");
    const [page] = (await f.targets()).filter((t) => t.url.startsWith(f.site));
    assert.deepEqual(await reloadOutsideRun(page.webSocketDebuggerUrl), { reloaded: true }, "after the script the dirty page reloads without asking");
  } finally {
    await f.cleanup();
  }
});

test("finish() and the idle finish close dirty agent pages without a dialog", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const r = await f.run(`
      const a = await taskSpace("finished");
      await a.page("p1").goto("${f.site}/finish");
      await a.page("p1").fill("#name", "x");
      await a.finish();
      const b = await taskSpace("forgotten");
      await b.page("p1").goto("${f.site}/idle");
      await b.page("p1").fill("#name", "x");
      console.log(b.spaceId);
    `);
    assert.equal(r.status, 0, r.stderr);
    const urls = async () => (await f.targets()).map((t) => t.url).filter((u) => u.startsWith(f.site));
    assert.deepEqual(await urls(), [`${f.site}/idle`]);
    const finished = await finishUnneededSpaces(paths(f.home), Number(E2E_PORT), Date.now() + (IDLE_FINISH_MINUTES + 1) * 60_000);
    assert.deepEqual(finished, [Number(r.stdout.trim())]);
    assert.ok(await until(async () => (await urls()).length === 0, 3000), `the idle space's dirty page closed: ${await urls()}`);
  } finally {
    await f.cleanup();
  }
});

test("a page given back to the user, released or kept, and a tab Baton never labeled still ask before they are left", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    await f.start();
    const own = /** @type {{ id: string, webSocketDebuggerUrl: string }} */ (await (await fetch(`http://127.0.0.1:${E2E_PORT}/json/new?${f.site}/own`, { method: "PUT" })).json());
    await typeInto(own.webSocketDebuggerUrl);
    const r = await f.run(`
      const t = await taskSpace("give back");
      const p1 = t.page("p1");
      await p1.goto("${f.site}/kept");
      await p1.fill("#name", "x");
      const p2 = await t.newPage();
      await p2.goto("${f.site}/released");
      await p2.fill("#name", "x");
      await t.release(p2.label);
      await t.finish({ keep: ["p1"] });
    `);
    assert.equal(r.status, 0, r.stderr);
    const byUrl = new Map((await f.targets()).map((t) => [new URL(t.url).pathname, t.webSocketDebuggerUrl]));
    for (const path of ["/kept", "/released", "/own"]) {
      const ws = byUrl.get(path);
      assert.ok(ws, `${path} is open`);
      assert.deepEqual(await reloadOutsideRun(ws), { dialog: "beforeunload" }, `${path} asks before it is left`);
    }
  } finally {
    await f.cleanup();
  }
});

test("a page handed to the user asks before it is left, and is quiet again once the agent takes it back", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const r = await f.run(`
      const t = await taskSpace("hand off");
      await t.page("p1").goto("${f.site}/handed");
      await t.page("p1").fill("#name", "x");
      const p2 = await t.newPage();
      await p2.goto("${f.site}/back");
      await p2.fill("#name", "x");
      await t.handOff();
      console.log(t.spaceId);
    `);
    assert.equal(r.status, 0, r.stderr);
    const id = Number(r.stdout.trim().split("\n").at(-1));
    const tabs = new Map((await f.targets()).map((t) => [new URL(t.url).pathname, t.webSocketDebuggerUrl]));
    await typeInto(/** @type {string} */ (tabs.get("/handed")));
    assert.deepEqual(await reloadOutsideRun(/** @type {string} */ (tabs.get("/handed"))), { dialog: "beforeunload" }, "the user's unsaved input asks before a reload");

    await typeInto(/** @type {string} */ (tabs.get("/back")));
    const back = await f.run(`const t = await takeOverTaskSpace(${id}); console.log(JSON.stringify(await t.page("p2").goto("${f.site}/back-again")));`);
    assert.equal(back.status, 0, back.stderr);
    assert.equal(JSON.parse(back.stdout).dialog, undefined, "the agent leaves the page it took back without a dialog");
    const again = /** @type {string} */ ((await f.targets()).find((t) => t.url.endsWith("/back-again"))?.webSocketDebuggerUrl);
    await typeInto(again);
    assert.deepEqual(await reloadOutsideRun(again), { reloaded: true }, "after the run the agent's page reloads without asking");
  } finally {
    await f.cleanup();
  }
});

test("while requestHelp waits the page asks before it is left, in every document, and after Continue it is quiet again", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const help = f.runInBackground(`
      const t = await taskSpace("help");
      const p = t.page("p1");
      await p.goto("${f.site}/help");
      await p.fill("#name", "x");
      console.log("space", t.spaceId);
      const h = await t.requestHelp("Type your name", { timeout: 30000 });
      console.log(JSON.stringify({ ...h, reload: await p.reload() }));
    `);
    assert.ok(await until(() => /space \d+/.test(help.output()), 15000), help.output());
    const id = Number(/space (\d+)/.exec(help.output())?.[1]);
    assert.ok(await until(() => readControl(paths(f.home), id) === "user", 5000), "the space went to the user");
    const tab = async () => /** @type {string} */ ((await f.targets()).find((t) => t.url.startsWith(f.site))?.webSocketDebuggerUrl);
    await typeInto(await tab());
    assert.deepEqual(await reloadOutsideRun(await tab()), { dialog: "beforeunload" }, "the page the agent filled asks");
    await typeInto(await tab());
    assert.deepEqual(await reloadOutsideRun(await tab()), { dialog: "beforeunload" }, "and so does the document the user loaded during the wait");

    await typeInto(await tab());
    await f.space(id, "release");
    assert.equal(await help.exited, 0, help.output());
    const out = JSON.parse(help.output().trim().split("\n").at(-1) ?? "");
    assert.equal(out.resumed, "user");
    assert.equal(out.reload.dialog, undefined, "back with the agent, the user's unsaved input no longer asks");
  } finally {
    await f.cleanup();
  }
});

test("a page the user takes over with baton space asks before it is left, iframes included, until the user gives it back", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const r = await f.run(`
      const t = await taskSpace("take over");
      await t.page("p1").goto("${f.site}/taken");
      await t.page("p1").fill("#name", "x");
      const p2 = await t.newPage();
      await p2.goto("${f.site}/framed");
      console.log(t.spaceId);
    `);
    assert.equal(r.status, 0, r.stderr);
    const id = Number(r.stdout.trim().split("\n").at(-1));
    await f.space(id, "takeover");
    const tab = async (/** @type {string} */ path) => /** @type {string} */ ((await f.targets()).find((t) => new URL(t.url).pathname === path)?.webSocketDebuggerUrl);
    await typeInto(await tab("/taken"));
    assert.deepEqual(await reloadOutsideRun(await tab("/taken")), { dialog: "beforeunload" }, "the page asks");
    await typeIntoFrame(await tab("/framed"));
    assert.deepEqual(await reloadOutsideRun(await tab("/framed")), { dialog: "beforeunload" }, "the form in another site's iframe asks");

    await typeInto(await tab("/taken"));
    await f.space(id, "release");
    assert.deepEqual(await reloadOutsideRun(await tab("/taken")), { reloaded: true }, "given back, the page is the agent's and reloads without asking");
  } finally {
    await f.cleanup();
  }
});

test("take-over and release answer at once with a page the user closed or one that shows Leave site", { skip: SKIP }, async () => {
  const f = await fixture();
  try {
    const r = await f.run(`
      const t = await taskSpace("stuck");
      await t.page("p1").goto("${f.site}/closed");
      const p2 = await t.newPage();
      await p2.goto("${f.site}/asking");
      console.log(t.spaceId);
    `);
    assert.equal(r.status, 0, r.stderr);
    const id = Number(r.stdout.trim().split("\n").at(-1));
    const tab = async (/** @type {string} */ path) => (await f.targets()).find((t) => new URL(t.url).pathname === path);
    await fetch(`http://127.0.0.1:${E2E_PORT}/json/close/${(await tab("/closed"))?.id}`);
    let started = Date.now();
    const takeover = await f.space(id, "takeover");
    assert.equal(takeover.status, 0, takeover.stderr);
    assert.ok(Date.now() - started < 3000, `takeover took ${Date.now() - started} ms`);

    const asking = /** @type {string} */ ((await tab("/asking"))?.webSocketDebuggerUrl);
    await typeInto(asking);
    const held = await connect(asking);
    /** @type {Promise<void>} */
    const opened = new Promise((resolve) => held.events((m) => m.method === "Page.javascriptDialogOpening" && resolve()));
    await held.send("Page.enable");
    held.send("Runtime.evaluate", { expression: "location.reload()" });
    await opened;
    started = Date.now();
    const release = await f.space(id, "release");
    const took = Date.now() - started;
    await held.send("Page.handleJavaScriptDialog", { accept: false });
    held.close();
    assert.equal(release.status, 0, release.stderr);
    assert.ok(took < 5000, `release with Leave site open took ${took} ms`);
    assert.equal(readControl(paths(f.home), id), null);
  } finally {
    await f.cleanup();
  }
});

for (const answered of ["left open", "answered Stay on", "answered Stay, then OK to a confirm, on"])
  test(`requestHelp resumes when the user closed a page, or ${answered} Leave site, during the wait`, { skip: SKIP }, async () => {
    const f = await fixture();
    try {
      const help = f.runInBackground(`
        const t = await taskSpace("help closed");
        await t.page("p1").goto("${f.site}/stays");
        const p2 = await t.newPage();
        await p2.goto("${f.site}/closes");
        console.log("space", t.spaceId);
        const h = await t.requestHelp("Sign in", { timeout: 30000 });
        const fill = await t.page("p1").fill("#name", "agent", { timeout: 3000 });
        console.log(JSON.stringify({ ...h, fill, reload: await t.page("p1").reload() }));
      `);
      assert.ok(await until(() => /space \d+/.test(help.output()), 15000), help.output());
      const id = Number(/space (\d+)/.exec(help.output())?.[1]);
      assert.ok(await until(() => readControl(paths(f.home), id) === "user", 5000), "the space went to the user");
      const tab = async (/** @type {string} */ path) => (await f.targets()).find((t) => new URL(t.url).pathname === path);
      await fetch(`http://127.0.0.1:${E2E_PORT}/json/close/${(await tab("/closes"))?.id}`);
      const stays = /** @type {string} */ ((await tab("/stays"))?.webSocketDebuggerUrl);
      await typeInto(stays);
      const held = await connect(stays);
      /** @type {Promise<void>} */
      let opened = new Promise((resolve) => held.events((m) => m.method === "Page.javascriptDialogOpening" && resolve()));
      await held.send("Page.enable");
      held.send("Runtime.evaluate", { expression: "location.reload()" });
      await opened;
      if (answered !== "left open") await held.send("Page.handleJavaScriptDialog", { accept: false });
      if (answered.includes("confirm")) {
        opened = new Promise((resolve) => held.events((m) => m.method === "Page.javascriptDialogOpening" && resolve()));
        held.send("Runtime.evaluate", { expression: "confirm('Save changes?')" });
        await opened;
        await held.send("Page.handleJavaScriptDialog", { accept: true });
      }
      held.close();
      clearUserControl(paths(f.home), id);
      assert.equal(await help.exited, 0, help.output());
      const out = JSON.parse(help.output().trim().split("\n").at(-1) ?? "");
      assert.equal(out.resumed, "user");
      assert.equal(out.fill.dialog, undefined, "the run chose Stay on the user's dialog and drives the page at once");
      assert.equal(out.reload.dialog, undefined, "and reloads it quietly");
    } finally {
      await f.cleanup();
    }
  });

/** Types into the form of a tab over its own connection, as the user would, so leaving it asks. @param {string} wsUrl */
async function typeInto(wsUrl) {
  const tab = await connect(wsUrl);
  const ready = async () => (await tab.send("Runtime.evaluate", { expression: "!!document.getElementById('name')", returnByValue: true })).result?.result?.value === true;
  assert.ok(await until(ready, 5000), "the tab loaded its form");
  await tab.send("Runtime.evaluate", { expression: "document.getElementById('name').focus()" });
  await tab.send("Input.insertText", { text: "mine" });
  tab.close();
}

/** Clicks into the iframe's form and types, as the user would. @param {string} wsUrl */
async function typeIntoFrame(wsUrl) {
  const tab = await connect(wsUrl);
  const box = async () => (await tab.send("Runtime.evaluate", { expression: "(() => { const f = document.querySelector('iframe'); if (!f) return null; const r = f.getBoundingClientRect(); return [r.x + 20, r.y + 12]; })()", returnByValue: true })).result?.result?.value;
  assert.ok(await until(async () => Array.isArray(await box()), 5000), "the tab loaded its iframe");
  await sleep(300);
  const [x, y] = await box();
  for (const type of ["mousePressed", "mouseReleased"]) await tab.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  await tab.send("Input.insertText", { text: "mine" });
  tab.close();
}

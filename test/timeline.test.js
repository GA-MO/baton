// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MAX_ACTIONS, appendAction, loggedReceipt, readActions } from "../src/actions.js";
import { BatonError } from "../src/errors.js";
import { Run } from "../src/runtime.js";
import { controlSpace, jpegSize } from "../src/space.js";
import { status } from "../src/status.js";
import { acquireLease, createSpace, ensureDirs, loadSpace, paths, saveSpace, writeControl } from "../src/store.js";
import { baton } from "./cli-helper.js";
import { POSIX_MODES, tempDir } from "./tmp.js";

const SECRET = "hunter2-TOPSECRET";
const PAGE_TEXT = "Welcome back, Jane Doe";

/**
 * A space with page p1 bound to a fake playwright-core page whose locators all match one 80x30
 * element at (100, 200). `sent` records input that reached the fake; `fail` makes a method throw.
 */
async function fakeSpace() {
  const p = paths(tempDir("baton-timeline-"));
  ensureDirs(p);
  const r = createSpace(p, "timeline");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
  /** @type {string[]} */
  const sent = [];
  /** @type {Set<string>} */
  const fail = new Set();
  const view = { url: "https://shop.example/cart", title: "Cart", dialogs: 0 };
  const act = (/** @type {string} */ name) => async (/** @type {any[]} */ ...args) => {
    if (args.some((a) => a?.trial)) return;
    if (fail.has(name)) throw new Error(`${name} failed`);
    sent.push(`${name} ${args.filter((a) => typeof a === "string").join(" ")}`.trim());
  };
  const element = {
    click: act("click"),
    dblclick: act("dblclick"),
    hover: act("hover"),
    fill: act("fill"),
    press: act("press"),
    focus: async () => {},
    selectOption: act("selectOption"),
    evaluate: async (/** @type {Function} */ fn) => (fn.name === "readTarget" ? { shown: true, kind: "select", multiple: false, options: [{ value: SECRET, label: SECRET, disabled: false }] } : Promise.reject(new Error("no page"))),
    setInputFiles: act("setInputFiles"),
    waitFor: async () => {},
    dragTo: act("dragTo"),
    innerText: async () => PAGE_TEXT,
    boundingBox: async () => ({ x: 100, y: 200, width: 80, height: 30 }),
    first: () => element,
    nth: () => element,
    filter: () => element,
  };
  const pw = {
    url: () => view.url,
    title: async () => view.title,
    goto: async (/** @type {string} */ url) => {
      sent.push(`goto ${url}`);
      view.url = url;
    },
    evaluate: async () => ({ ...view }),
    locator: () => element,
    getByRole: () => element,
    keyboard: { type: act("type"), insertText: act("insertText"), press: act("key") },
    mouse: { click: act("mouse.click") },
    waitForLoadState: async () => {},
    on() {},
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    addInitScript: async () => ({ dispose: async () => {} }),
    isClosed: () => false,
    frames: () => [],
  };
  const cdp = { on() {}, send: async () => ({ targetInfo: { targetId: "T1" } }) };
  const context = { on() {}, pages: () => [pw], newCDPSession: async () => cdp };
  const session = {
    on() {},
    /** @param {string} method */
    send: async (method) => (method === "Target.getTargets" ? { targetInfos: [{ targetId: "T1", type: "page", title: "", url: view.url }] } : {}),
  };
  const run = new Run(p, /** @type {any} */ ({ contexts: () => [context], on() {} }), /** @type {any} */ (session));
  const task = await run.taskSpace(r.id);
  const file = path.join(p.spaces, `${r.id}.actions.jsonl`);
  return { p, id: r.id, run, task, page: task.page("p1"), sent, fail, file };
}

test("the timeline records each action's kind and target, and never typed text, file names, headers or page text", async () => {
  const { page, sent, file, run } = await fakeSpace();
  await page.goto(`https://shop.example/login?otp=${SECRET}#${SECRET}`);
  await page.fill("#password", SECRET, { label: "Password" });
  await page.press("#password", "Enter");
  await page.keyboard.type(SECRET);
  await page.keyboard.insertText(SECRET);
  await page.keyboard.paste({ text: SECRET, html: `<b>${SECRET}</b>` });
  for (const ch of "hunter2") await page.keyboard.press(ch);
  await page.fetch(`/api/login?token=${SECRET}`, { method: "POST", headers: { authorization: `Bearer ${SECRET}`, cookie: `sid=${SECRET}` }, body: SECRET });
  await page.innerText("#greeting");
  await page.evaluate((/** @type {string} */ s) => s, SECRET);
  await page.setInputFiles("#avatar", `/Users/me/${SECRET}.png`);
  await page.selectOption("#country", SECRET);
  assert.ok(sent.includes(`fill ${SECRET}`) && sent.includes(`type ${SECRET}`), "the secret did reach the page");

  const raw = fs.readFileSync(file, "utf8");
  for (const forbidden of [SECRET, "hunter2", "TOPSECRET", "Welcome back", "Jane"]) assert.ok(!raw.includes(forbidden), `the log holds "${forbidden}":\n${raw}`);
  const lines = readActions(run.paths, page.spaceId);
  assert.deepEqual(
    lines.map((l) => [l.action, l.target]),
    [
      ["goto", "https://shop.example/login"],
      ["fill", "#password"],
      ["press", "#password Enter"],
      ["type", null],
      ["insertText", null],
      ["paste", null],
      ...[..."hunter2"].map((/** @type {string} */ _) => ["press", "key"]),
      ["fetch", "POST https://shop.example/api/login"],
      ["innerText", "#greeting"],
      ["evaluate", null],
      ["upload", "#avatar"],
      ["select", "#country"],
    ],
  );
  assert.equal(lines[1].label, "Password");
  assert.deepEqual(lines[0].receipt, { url: { from: "https://shop.example/cart", to: "https://shop.example/login" } });
  for (const l of lines) {
    assert.equal(l.page, "p1");
    assert.equal(l.outcome, "ok");
    assert.ok(Math.abs(Date.parse(l.t) - Date.now()) < 60_000, l.t);
  }
  if (POSIX_MODES) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await run.dispose();
});

test("the timeline records the page an action left loading, without its query or user info", () => {
  const logged = loggedReceipt({ popups: [], loading: `https://user:${SECRET}@shop.example/pay?token=${SECRET}#${SECRET}` });
  assert.deepEqual(logged, { loading: "https://shop.example/pay" });
  assert.deepEqual(loggedReceipt({ popups: [] }), {});
});

test("pointer actions record the element's centre or the mouse point; other actions have no cursor", async () => {
  const { page, run } = await fakeSpace();
  await page.click("#buy", { label: "Buy now" });
  await page.hover("#menu");
  await page.mouse.click(12, 34, { label: "map pin" });
  await page.fill("#q", "shoes");
  const lines = readActions(run.paths, page.spaceId);
  assert.deepEqual(
    lines.map((l) => [l.action, l.label, l.cursor]),
    [
      ["click", "Buy now", { x: 140, y: 215 }],
      ["hover", null, { x: 140, y: 215 }],
      ["click", "map pin", { x: 12, y: 34 }],
      ["fill", null, null],
    ],
  );
  await run.dispose();
});

test("a failed action is logged with its error code; a hard stop is not logged as an action", async () => {
  const { p, id, page, fail, run } = await fakeSpace();
  fail.add("click");
  await assert.rejects(page.click("#pay"), (e) => e instanceof BatonError && e.code === "effect-unknown");
  writeControl(p, id, "user");
  await assert.rejects(page.goto("https://shop.example/"), (e) => e instanceof BatonError && e.code === "user-control");
  assert.deepEqual(
    readActions(p, id).map((l) => [l.action, l.outcome]),
    [["click", "effect-unknown"]],
  );
  await run.dispose();
});

test("the timeline keeps only the newest 200 lines", async () => {
  const { p, id, page, file, run } = await fakeSpace();
  for (let i = 0; i < MAX_ACTIONS + 5; i++) await page.goto(`https://shop.example/item/${i}`);
  const lines = readActions(p, id);
  assert.equal(MAX_ACTIONS, 200);
  assert.equal(lines.length, 200);
  assert.equal(fs.readFileSync(file, "utf8").trimEnd().split("\n").length, 200);
  assert.equal(lines[0].target, "https://shop.example/item/5");
  assert.equal(lines.at(-1)?.target, "https://shop.example/item/204");
  await run.dispose();
});

test("the timeline is deleted when the agent finishes the space", async () => {
  const { page, task, file, run } = await fakeSpace();
  await page.goto("https://shop.example/");
  assert.ok(fs.existsSync(file));
  await task.finish();
  assert.ok(!fs.existsSync(file));
  await run.dispose();
});

test("the timeline is deleted on stop, by the run holding the space or by baton space stop when none does", async () => {
  const held = await fakeSpace();
  await held.page.goto("https://shop.example/");
  writeControl(held.p, held.id, "stopped");
  await assert.rejects(held.page.goto("https://shop.example/next"), (e) => e instanceof BatonError && e.code === "stopped");
  assert.ok(!fs.existsSync(held.file), "the holder finishes the space and deletes the timeline at its next call");
  await held.run.dispose();

  const unheld = await fakeSpace();
  await unheld.page.goto("https://shop.example/");
  await unheld.run.dispose();
  assert.ok(fs.existsSync(unheld.file), "the timeline outlives the run while the space is live");
  assert.deepEqual(await controlSpace(unheld.p, 9399, unheld.id, "stop"), { id: unheld.id, control: "stopped" });
  assert.deepEqual(loadSpace(unheld.p, unheld.id), { state: "finished" });
  assert.ok(!fs.existsSync(unheld.file));
});

test("baton space takeover and release change control while the agent Chrome is stopped", async () => {
  const p = paths(tempDir("baton-timeline-"));
  ensureDirs(p);
  const r = createSpace(p, "offline");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "GONE", origin: "agent" }] });
  assert.deepEqual(await controlSpace(p, 9399, r.id, "takeover"), { id: r.id, control: "user" });
  assert.deepEqual(await controlSpace(p, 9399, r.id, "takeover"), { id: r.id, control: "user" }, "a second take-over is a no-op");
  assert.deepEqual(await controlSpace(p, 9399, r.id, "release"), { id: r.id, control: null });
  assert.deepEqual(await controlSpace(p, 9399, r.id, "release"), { id: r.id, control: null }, "a second release is a no-op");
});

test("status reports each space's last action, and baton space actions returns the lines since a time", async () => {
  const p = paths(tempDir("baton-timeline-"));
  ensureDirs(p);
  const id = createSpace(p, "listed").id;
  const quiet = createSpace(p, "quiet").id;
  const line = (/** @type {string} */ t, /** @type {string} */ action) => ({ t, page: "p1", action, label: null, target: "#a", outcome: "ok", receipt: null, cursor: null });
  const lease = acquireLease(p, id);
  appendAction(p, id, line("2026-10-15T09:00:00.000Z", "goto"));
  appendAction(p, id, { ...line("2026-10-15T09:00:01.000Z", "click"), label: "Save" });
  lease.release();

  const s = await status(p, 9399);
  assert.deepEqual(
    s.spaces.map((sp) => [sp.id, sp.lastAction]),
    [
      [id, { t: "2026-10-15T09:00:01.000Z", action: "click", label: "Save" }],
      [quiet, null],
    ],
  );
  const all = baton(["space", String(id), "actions", "--json"], { BATON_HOME: p.home });
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.deepEqual(all.json().map((/** @type {any} */ l) => l.action), ["goto", "click"]);
  const since = baton(["space", String(id), "actions", "--since", "2026-10-15T16:00:00+07:00", "--json"], { BATON_HOME: p.home });
  assert.deepEqual(since.json().map((/** @type {any} */ l) => l.action), ["click"], "a time with an offset is compared as an instant");
  assert.deepEqual(baton(["space", String(quiet), "actions", "--json"], { BATON_HOME: p.home }).json(), []);
  const bad = baton(["space", String(id), "actions", "--since", "yesterday", "--json"], { BATON_HOME: p.home });
  assert.equal(bad.status, 2);
  assert.equal(bad.json().error.code, "usage");
  assert.equal(baton(["space", "99", "actions", "--json"], { BATON_HOME: p.home }).json().error.code, "not-found");
});

test("the preview's size is read from the JPEG frame header, past other segments", () => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0)];
  const dht = [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00];
  const sof2 = [0xff, 0xc2, 0x00, 0x11, 0x08, 0x02, 0x17, 0x03, 0xc0, 0x03, ...Array(9).fill(0)];
  assert.deepEqual(jpegSize(Buffer.from([0xff, 0xd8, ...app0, ...dht, ...sof2, 0xff, 0xd9])), { width: 960, height: 535 });
  assert.throws(() => jpegSize(Buffer.from("not a jpeg at all")), /not a JPEG/);
});

test("baton space preview refuses a bad width, a missing space and a stopped browser", () => {
  const p = paths(tempDir("baton-timeline-"));
  ensureDirs(p);
  const id = createSpace(p, "preview").id;
  const run = (/** @type {string[]} */ args) => baton(["space", ...args, "--json"], { BATON_HOME: p.home });
  for (const width of ["0", "abc", "5000"]) {
    const r = run([String(id), "preview", "--width", width]);
    assert.equal(r.status, 2, width);
    assert.equal(r.json().error.code, "usage");
  }
  assert.equal(run(["99", "preview"]).json().error.code, "not-found");
  const stopped = run([String(id), "preview"]);
  assert.equal(stopped.status, 3);
  assert.equal(stopped.json().error.code, "browser-unavailable");
});

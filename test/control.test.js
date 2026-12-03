// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { BatonError } from "../src/errors.js";
import { Run } from "../src/runtime.js";
import { status } from "../src/status.js";
import { acquireLease, clearUserControl, createSpace, ensureDirs, finishSpace, loadSpace, paths, readControl, saveSpace, spaceState, writeControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

function tmpHome() {
  const p = paths(tempDir("baton-control-"));
  ensureDirs(p);
  return p;
}

/** A space with one agent page on target T1. @param {import("../src/store.js").Paths} p */
function spaceWithPage(p) {
  const r = createSpace(p, "triage");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
  return r.id;
}

/**
 * Just enough of a playwright-core Browser and CDP session for TaskSpace bookkeeping. `driven` counts
 * calls that would drive the page; a hard stop must happen before any of them.
 */
function fakeRun(/** @type {import("../src/store.js").Paths} */ p) {
  const driven = { count: 0 };
  const pw = {
    url: () => (driven.count++, "about:blank"),
    goto: async () => void driven.count++,
    evaluate: async () => true,
    on() {},
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    addInitScript: async () => ({ dispose: async () => {} }),
    isClosed: () => false,
    frames: () => [],
  };
  const context = {
    on() {},
    pages: () => [pw],
    newCDPSession: async () => ({ on() {}, send: async () => ({ targetInfo: { targetId: "T1" } }) }),
  };
  const session = {
    on() {},
    /** @param {string} method */
    send: async (method) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T1", type: "page", title: "", url: "about:blank" }] };
      if (method === "Browser.getWindowForTarget") return { windowId: 1 };
      if (method === "Target.createTarget") return { targetId: "T1" };
      return {};
    },
  };
  const run = new Run(p, /** @type {any} */ ({ contexts: () => [context], on() {} }), /** @type {any} */ (session));
  return { run, driven };
}

/** @param {Promise<unknown>} promise @param {string} code */
async function rejectsWith(promise, code) {
  await assert.rejects(promise, (e) => e instanceof BatonError && e.code === code && e.exit === 5);
}

test("the control file: user is cleared by the agent side, stopped never is, anything unreadable stops the agent", () => {
  const p = tmpHome();
  assert.equal(readControl(p, 1), null);
  writeControl(p, 1, "user");
  assert.equal(readControl(p, 1), "user");
  assert.equal(clearUserControl(p, 1), null);
  assert.equal(readControl(p, 1), null);
  assert.equal(clearUserControl(p, 1), null, "clearing nothing is fine");
  writeControl(p, 1, "stopped");
  assert.equal(clearUserControl(p, 1), "stopped");
  assert.equal(readControl(p, 1), "stopped");
  fs.writeFileSync(path.join(p.spaces, "2.control"), "garbage");
  assert.equal(readControl(p, 2), "user");
  assert.deepEqual(fs.readdirSync(p.spaces).filter((f) => f.includes(".clearing") || f.endsWith(".tmp")), [], "no claim or temp file left behind");
});

test("space state is derived: stopped, then waiting, then running while a live run holds the lease, else idle", () => {
  assert.equal(spaceState("stopped", 42), "stopped");
  assert.equal(spaceState("stopped", undefined), "stopped");
  assert.equal(spaceState("user", 42), "waiting");
  assert.equal(spaceState("user", undefined), "waiting");
  assert.equal(spaceState(null, 42), "running");
  assert.equal(spaceState(null, undefined), "idle");
});

test("status lists live spaces with state, control and lease holder, and the last import", async () => {
  const p = tmpHome();
  const ids = ["running", "waiting", "idle", "stopped", "finished", "dead lease"].map((name) => createSpace(p, name).id);
  const lease = acquireLease(p, ids[0]);
  acquireLease(p, ids[1]);
  writeControl(p, ids[1], "user");
  writeControl(p, ids[3], "stopped");
  finishSpace(p, ids[4]);
  const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
  fs.writeFileSync(path.join(p.spaces, `${ids[5]}.lease`), dead.stdout.trim());

  const s = await status(p, 9399);
  assert.equal(s.home, p.home);
  assert.deepEqual(s.browser, { state: "stopped", pid: null, port: 9399, rssMB: null });
  assert.deepEqual(
    s.spaces.map((sp) => [sp.name, sp.state, sp.control, sp.leasePid]),
    [
      ["running", "running", null, process.pid],
      ["waiting", "waiting", "user", process.pid],
      ["idle", "idle", null, null],
      ["stopped", "stopped", "stopped", null],
      ["dead lease", "idle", null, null],
    ],
  );
  for (const sp of s.spaces) {
    assert.equal(sp.agent, "Agent");
    assert.ok(Math.abs(Date.parse(String(sp.startedAt)) - Date.now()) < 60_000, String(sp.startedAt));
    assert.deepEqual(sp.pages, [], "a stopped Chrome has no pages");
    assert.ok(!Number.isNaN(Date.parse(sp.updatedAt)) && Date.parse(sp.updatedAt) > Date.now() - 60_000, sp.updatedAt);
  }
  assert.equal(s.imported, null);
  const record = { at: "2026-10-14T22:33:51.000Z", from: "Default", filter: { kind: "all", except: ["mybank.co.th"] } };
  fs.writeFileSync(path.join(p.imported, "import.json"), JSON.stringify(record));
  assert.deepEqual((await status(p, 9399)).imported, record);
  lease.release();
});

test("taking over stops the running script at its next page call, before the page is driven, even if the script catches it", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  const { run, driven } = fakeRun(p);
  const task = await run.taskSpace(id);
  const page = task.page("p1");
  writeControl(p, id, "user");
  await rejectsWith(page.goto("https://example.com"), "user-control");
  await assert.rejects(page.url(), /hard stop: do not retry and do not take control back.*takeOverTaskSpace\(1\)/);
  await rejectsWith(page.waitForTimeout(10), "user-control");
  assert.throws(() => task.page("p1"), /hard stop/);
  assert.equal(driven.count, 0);
  assert.equal(run.controlError()?.code, "user-control", "the run still exits 5 when the script swallowed the error");
  assert.equal(task.ownership, "user");
  assert.equal(readControl(p, id), "user", "the agent never clears it by running");
  await run.dispose();
});

test("handOff writes the same state as the human taking over", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  const { run, driven } = fakeRun(p);
  const task = await run.taskSpace(id);
  await task.handOff({ message: "sign in" });
  assert.equal(readControl(p, id), "user");
  await rejectsWith((async () => task.page("p1").title())(), "user-control");
  assert.equal(driven.count, 0);
  await run.dispose();
});

test("a new run cannot resume a space the user holds; takeOverTaskSpace clears it and the space works again", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  writeControl(p, id, "user");
  const first = fakeRun(p);
  await rejectsWith(first.run.taskSpace(id), "user-control");
  acquireLease(p, id).release();
  const second = fakeRun(p);
  const task = await second.run.takeOver(id);
  assert.equal(readControl(p, id), null);
  assert.equal(task.ownership, "agent");
  await task.page("p1").url();
  assert.equal(second.driven.count, 1);
  assert.equal(second.run.controlError(), undefined);
  await second.run.dispose();
});

test("stop is final: the running script stops, the space is finished, and takeOverTaskSpace cannot undo it", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  const { run, driven } = fakeRun(p);
  const task = await run.taskSpace(id);
  writeControl(p, id, "stopped");
  await assert.rejects(async () => task.page("p1").url(), (e) => e instanceof BatonError && e.code === "stopped" && /stopped the task.*Report what you did and end/.test(e.message));
  assert.equal(driven.count, 0);
  assert.deepEqual(loadSpace(p, id), { state: "finished" });
  acquireLease(p, id).release();
  for (const attempt of [(/** @type {Run} */ r) => r.takeOver(id), (/** @type {Run} */ r) => r.taskSpace(id)]) {
    const next = fakeRun(p);
    await rejectsWith(attempt(next.run), "stopped");
    assert.equal(next.run.controlError()?.code, "stopped");
  }
  assert.equal(readControl(p, id), "stopped");
  await run.dispose();
});

test("a space stopped after the script's last call is finished when the run ends", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  const { run } = fakeRun(p);
  await run.taskSpace(id);
  writeControl(p, id, "stopped");
  await run.dispose();
  assert.deepEqual(loadSpace(p, id), { state: "finished" });
  acquireLease(p, id).release();
});

test("a stopped space that no run holds is finished by the next run that touches it", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  writeControl(p, id, "stopped");
  const { run } = fakeRun(p);
  await rejectsWith(run.takeOver(id), "stopped");
  assert.deepEqual(loadSpace(p, id), { state: "finished" });
  acquireLease(p, id).release();
});

test("the agent is detected from the environment once, when the space is created", async () => {
  const markers = ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CURSOR_AGENT"];
  const saved = Object.fromEntries(markers.map((k) => [k, process.env[k]]));
  const detect = async (/** @type {Record<string, string>} */ env) => {
    for (const k of markers) delete process.env[k];
    Object.assign(process.env, env);
    const p = tmpHome();
    const { run } = fakeRun(p);
    const task = await run.taskSpace("detect");
    await run.dispose();
    for (const k of markers) delete process.env[k];
    const [sp] = (await status(p, 9399)).spaces;
    assert.equal(sp.id, task.spaceId);
    return sp.agent;
  };
  try {
    assert.equal(await detect({ CLAUDECODE: "1" }), "Claude");
    assert.equal(await detect({ CODEX_THREAD_ID: "019a" }), "Codex");
    assert.equal(await detect({ CODEX_SANDBOX: "seatbelt" }), "Codex");
    assert.equal(await detect({ CURSOR_AGENT: "1" }), "Grok Build");
    assert.equal(await detect({ CLAUDECODE: "" }), "Agent", "an empty variable is not a marker");
    assert.equal(await detect({}), "Agent");
  } finally {
    for (const k of markers) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  }
});

test("status reports null agent and startedAt for a record written before they existed", async () => {
  const p = tmpHome();
  fs.writeFileSync(path.join(p.spaces, "1.json"), JSON.stringify({ id: 1, name: "old", nextLabel: 1, pages: [] }));
  const [sp] = (await status(p, 9399)).spaces;
  assert.equal(sp.agent, null);
  assert.equal(sp.startedAt, null);
});

test("taskSpace(name) picks up the idle space of that name this agent left, instead of opening another window", async () => {
  const p = tmpHome();
  const first = fakeRun(p);
  const a = await first.run.taskSpace("orders");
  await first.run.dispose();

  const second = fakeRun(p);
  assert.equal((await second.run.taskSpace("orders")).spaceId, a.spaceId, "idle space reused");
  const third = fakeRun(p);
  const b = await third.run.taskSpace("orders");
  assert.notEqual(b.spaceId, a.spaceId, "a space another run holds is not shared");
  await second.run.dispose();
  await third.run.dispose();

  writeControl(p, b.spaceId, "user");
  const fourth = fakeRun(p);
  assert.equal((await fourth.run.taskSpace("orders")).spaceId, a.spaceId, "a space the user holds is skipped");
  await fourth.run.dispose();
  const other = fakeRun(p);
  assert.notEqual((await other.run.taskSpace("other")).spaceId, a.spaceId, "only the exact name matches");
  await other.run.dispose();

  const loaded = loadSpace(p, a.spaceId);
  assert.equal(loaded.state, "live");
  if (loaded.state === "live") saveSpace(p, { ...loaded.record, pages: [{ label: "p1", targetId: "CLOSED", origin: "agent" }] });
  const last = fakeRun(p);
  const fresh = await last.run.taskSpace("orders");
  assert.ok(![a.spaceId, b.spaceId].includes(fresh.spaceId), "a space whose p1 is closed is not reused");
  await last.run.dispose();
});

test("a space nobody used for 30 minutes is finished by the next status, and resuming it says why", async () => {
  const p = tmpHome();
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const { run } = fakeRun(p);
    ids.push((await run.taskSpace(`job ${i}`)).spaceId);
    await run.dispose();
  }
  const [stale, waiting, recent] = ids;
  writeControl(p, waiting, "user");
  const old = new Date(Date.now() - 31 * 60_000);
  for (const id of [stale, waiting])
    for (const f of [`${id}.json`, `${id}.control`]) if (fs.existsSync(path.join(p.spaces, f))) fs.utimesSync(path.join(p.spaces, f), old, old);

  const listed = (await status(p, 9399)).spaces.map((/** @type {any} */ s) => s.id);
  assert.deepEqual(listed, [waiting, recent], "the idle space is gone; the one the user holds and the recent one stay");
  assert.equal(loadSpace(p, stale).state, "finished");
  await assert.rejects(fakeRun(p).run.taskSpace(stale), /finished \(baton finished it after 30 minutes without use\)/);
});

/** @param {import("../src/store.js").Paths} p */
async function fakeChrome(p) {
  const open = new Set(/** @type {string[]} */ ([]));
  const answer = { list: /** @type {string | undefined} */ (undefined) };
  const server = http.createServer((req, res) => {
    const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
    const body = req.url === "/json/version" ? { webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` } : [...open].map((id) => ({ id, type: "page", url: "about:blank", title: "" }));
    res.writeHead(200, { "content-type": "application/json" }).end(req.url === "/json/list" && answer.list !== undefined ? answer.list : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  fs.writeFileSync(p.endpoint, JSON.stringify({ pid: process.pid, port, wsUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` }));
  return { port, open, answer, close: () => new Promise((r) => server.close(() => r(undefined))) };
}

test("a space handed to the user is finished by the next status once its pages are closed, and kept while one is open", async () => {
  const p = tmpHome();
  const chrome = await fakeChrome(p);
  try {
    /** @param {string} name @param {import("../src/store.js").PageRecord[]} pages */
    const handedOff = (name, pages) => {
      const r = createSpace(p, name);
      saveSpace(p, { ...r, nextLabel: pages.length + 1, pages });
      writeControl(p, r.id, "user");
      return r.id;
    };
    const closed = handedOff("closed", [{ label: "p1", targetId: "CLOSED", origin: "agent" }]);
    const open = handedOff("open", [{ label: "p1", targetId: "GONE", origin: "agent" }, { label: "p2", targetId: "OPEN", origin: "popup" }]);
    const adopted = handedOff("adopted", [{ label: "p1", targetId: "MINE", origin: "adopted" }]);
    const helping = handedOff("helping", [{ label: "p1", targetId: "HELP", origin: "agent" }]);
    const lease = acquireLease(p, helping);
    for (const id of ["CLOSED", "GONE", "OPEN", "MINE", "HELP"]) chrome.open.add(id);

    const before = await status(p, chrome.port);
    assert.equal(before.browser.state, "running");
    assert.deepEqual(before.spaces.map((s) => [s.name, s.state]), [["closed", "waiting"], ["open", "waiting"], ["adopted", "waiting"], ["helping", "waiting"]]);

    for (const id of ["CLOSED", "GONE", "HELP"]) chrome.open.delete(id);
    const after = await status(p, chrome.port);
    assert.deepEqual(
      after.spaces.map((s) => [s.name, s.state, s.pages.map((pg) => pg.targetId)]),
      [["open", "waiting", ["OPEN"]], ["adopted", "waiting", ["MINE"]], ["helping", "waiting", []]],
      "the space whose every page closed is gone; one with a page or an adopted tab still open stays, and so does a requestHelp a run still waits on",
    );
    assert.equal(loadSpace(p, closed).state, "finished");
    assert.deepEqual([...chrome.open].sort(), ["MINE", "OPEN"], "nothing the user has open was closed");
    await assert.rejects(fakeRun(p).run.taskSpace(closed), /task space \d+ is finished/);

    chrome.open.delete("MINE");
    lease.release();
    assert.deepEqual((await status(p, chrome.port)).spaces.map((s) => s.name), ["open"], "the user closed the adopted tab, and the run that asked for help ended");
    assert.deepEqual([open, adopted, helping].map((id) => loadSpace(p, id).state), ["live", "finished", "finished"]);
  } finally {
    await chrome.close();
  }
});

test("a space handed to the user stays while the agent Chrome is not running, since its pages cannot be seen", async () => {
  const p = tmpHome();
  const r = createSpace(p, "handed off");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
  writeControl(p, r.id, "user");
  const s = await status(p, 9399);
  assert.equal(s.browser.state, "stopped");
  assert.deepEqual(s.spaces.map((sp) => [sp.id, sp.state]), [[r.id, "waiting"]]);
});

test("a space handed to the user stays while the agent Chrome's page list cannot be read, and goes once a real list lacks its pages", async () => {
  const p = tmpHome();
  const chrome = await fakeChrome(p);
  try {
    const r = createSpace(p, "handed off");
    saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
    writeControl(p, r.id, "user");
    for (const list of ["", "not json", "{}", "null", '{"id":"T1"}', '"T1"']) {
      chrome.answer.list = list;
      const s = await status(p, chrome.port);
      assert.equal(s.browser.state, "running");
      assert.deepEqual(s.spaces.map((sp) => [sp.id, sp.state]), [[r.id, "waiting"]], `kept after ${JSON.stringify(list)}`);
    }
    chrome.answer.list = "[1, null, {}]";
    assert.deepEqual((await status(p, chrome.port)).spaces, [], "a list of targets without T1 means its page is closed");
  } finally {
    await chrome.close();
  }
});

test("the step a taken-over run did not take is kept for the overlay, and the next run that holds the space drops it", async () => {
  const p = tmpHome();
  const id = spaceWithPage(p);
  const { run } = fakeRun(p);
  const page = (await run.taskSpace(id)).page("p1");
  writeControl(p, id, "user");
  await rejectsWith(page.goto("https://example.com/orders?token=S3CRET"), "user-control");
  const noted = loadSpace(p, id);
  assert.equal(noted.state, "live");
  const step = /** @type {any} */ (noted).record.nextStep;
  assert.equal(step.text, "Go to https://example.com/orders", "the URL without its query, as the timeline keeps it");
  assert.ok(Math.abs(Date.parse(step.at) - Date.now()) < 60_000);
  await rejectsWith(page.click("#save", { label: "Save the order" }), "user-control");
  assert.equal(/** @type {any} */ (loadSpace(p, id)).record.nextStep.text, "Save the order");
  run.spaces.get(id)?._release();

  clearUserControl(p, id);
  const next = fakeRun(p).run;
  await next.taskSpace(id);
  assert.equal(/** @type {any} */ (loadSpace(p, id)).record.nextStep, undefined);
});

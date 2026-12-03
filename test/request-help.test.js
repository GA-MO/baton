// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { BatonError } from "../src/errors.js";
import { Run } from "../src/runtime.js";
import { status } from "../src/status.js";
import { acquireLease, clearUserControl, createSpace, ensureDirs, loadSpace, paths, readControl, saveSpace, writeControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

const REASON = "Enter the code we sent to your phone";

/** A space with page p1 on a fake page whose URL and #ok visibility the test changes. */
async function fakeSpace() {
  const p = paths(tempDir("baton-help-"));
  ensureDirs(p);
  const r = createSpace(p, "help");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
  const state = { url: "https://bank.example/otp", visible: false, gotos: 0 };
  const element = { first: () => element, filter: () => element, isVisible: async () => state.visible };
  const pw = {
    url: () => state.url,
    goto: async () => void state.gotos++,
    evaluate: async () => ({ url: state.url, title: "", dialogs: 0 }),
    locator: () => element,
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
    send: async (method) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T1", type: "page", title: "", url: state.url }] };
      if (method === "Browser.getWindowForTarget") return { windowId: 1 };
      return {};
    },
  };
  /** @type {import("../src/notify.js").Notification[]} */
  const notified = [];
  const newRun = () => new Run(p, /** @type {any} */ ({ contexts: () => [context], on() {} }), /** @type {any} */ (session), { notify: (n) => notified.push(n) });
  const run = newRun();
  const task = await run.taskSpace(r.id);
  return { p, id: r.id, run, task, state, newRun, notified };
}

/** Advances the fake clock and lets the waiting loop run its file and page checks. @param {number} ms */
async function tick(ms) {
  mock.timers.tick(ms);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** @template T @param {Promise<T>} promise */
function track(promise) {
  /** @type {{ done: boolean, value?: T, error?: unknown }} */
  const t = { done: false };
  promise.then(
    (value) => Object.assign(t, { done: true, value }),
    (error) => Object.assign(t, { done: true, error }),
  );
  return t;
}

/** @param {import("../src/store.js").Paths} p */
const spaceStatus = async (p) => (await status(p, 9399)).spaces[0];

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => mock.timers.reset());

test("requestHelp hands the space over with its reason and resumes when the user gives it back", async () => {
  const { p, id, run, task, state } = await fakeSpace();
  const wait = track(task.requestHelp(REASON));
  await tick(0);
  assert.equal(readControl(p, id), "user");
  const waiting = await spaceStatus(p);
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.helpReason, REASON);
  await tick(5_000);
  assert.equal(wait.done, false);

  clearUserControl(p, id);
  await tick(1_000);
  assert.deepEqual(wait.value, { resumed: "user" });
  assert.equal((await spaceStatus(p)).helpReason, null);
  await task.page("p1").goto("https://bank.example/account");
  assert.equal(state.gotos, 1);
  assert.equal(run.controlError(), undefined);
  writeControl(p, id, "user");
  assert.equal((await spaceStatus(p)).helpReason, null, "a later take-over does not show the old reason");
  await run.dispose();
});

test("requestHelp shows a notification with the site, who waits and the reason", async () => {
  const { id, run, task, notified } = await fakeSpace();
  const wait = track(task.requestHelp(REASON));
  await tick(0);
  assert.deepEqual(notified, [{ title: "bank.example needs you", subtitle: `Agent is waiting in task space ${id}`, message: REASON }]);
  await tick(10_000);
  assert.equal(notified.length, 1, "one notification per request, not one per check");
  writeControl(run.paths, id, "stopped");
  await tick(1_000);
  assert.ok(wait.done);
  await run.dispose();
});

test("requestHelp is a page call like any other: it stops at once when the user already holds the space", async () => {
  const { p, id, run, task } = await fakeSpace();
  writeControl(p, id, "user");
  await assert.rejects(task.requestHelp(REASON), (e) => e instanceof BatonError && e.code === "user-control");
  assert.equal((await spaceStatus(p)).helpReason, null);
  await run.dispose();
});

test("requestHelp resumes on its own when the URL or selector condition is met, and gives the space back", async () => {
  for (const until of [{ url: /\/done/ }, { url: "bank.example/done" }, { selector: "#ok" }]) {
    const { p, id, run, task, state } = await fakeSpace();
    const wait = track(task.requestHelp(REASON, { until }));
    await tick(3_000);
    assert.equal(wait.done, false, JSON.stringify(String(Object.values(until)[0])));
    state.url = "https://bank.example/done?session=1";
    state.visible = true;
    await tick(1_000);
    assert.deepEqual(wait.value, { resumed: "condition" });
    assert.equal(readControl(p, id), null, "requestHelp clears user control itself");
    assert.equal((await spaceStatus(p)).helpReason, null);
    await run.dispose();
  }
});

test("Stop ends a help request with the stopped hard stop and finishes the space", async () => {
  const { p, id, run, task } = await fakeSpace();
  const wait = track(task.requestHelp(REASON, { until: { url: /\/done/ } }));
  await tick(2_000);
  writeControl(p, id, "stopped");
  await tick(1_000);
  assert.ok(wait.error instanceof BatonError && wait.error.code === "stopped" && wait.error.exit === 5, String(wait.error));
  assert.deepEqual(loadSpace(p, id), { state: "finished" });
  assert.equal(run.controlError()?.code, "stopped");
  await run.dispose();
});

test("a help request times out with help-timeout, the space stays the user's, and takeOverTaskSpace works as before", async () => {
  const { p, id, run, task, newRun } = await fakeSpace();
  const wait = track(task.requestHelp(REASON, { timeout: 5_000 }));
  await tick(0);
  await tick(4_000);
  assert.equal(wait.done, false);
  await tick(1_000);
  assert.ok(wait.error instanceof BatonError && wait.error.code === "help-timeout" && wait.error.exit === 5, String(wait.error));
  assert.match(wait.error.message, /takeOverTaskSpace\(\d+\) only after they say to continue/);
  assert.equal(readControl(p, id), "user");
  assert.equal((await spaceStatus(p)).helpReason, REASON, "baton status still shows what the agent asked for");
  await run.dispose();

  await assert.rejects(newRun().taskSpace(id), (e) => e instanceof BatonError && e.code === "user-control");
  acquireLease(p, id).release();
  const next = newRun();
  await next.takeOver(id);
  assert.equal(readControl(p, id), null);
  assert.equal((await spaceStatus(p)).helpReason, null);
  await next.dispose();
});

test("after a timed-out request, Return to agent hides the reason and the next run clears it", async () => {
  const { p, id, run, task, newRun } = await fakeSpace();
  const wait = track(task.requestHelp(REASON, { timeout: 1_000 }));
  await tick(0);
  await tick(1_000);
  assert.equal(/** @type {any} */ (wait.error)?.code, "help-timeout");
  await run.dispose();
  clearUserControl(p, id);
  assert.equal((await spaceStatus(p)).helpReason, null);
  const next = newRun();
  await next.taskSpace(id);
  await next.dispose();
  writeControl(p, id, "user");
  assert.equal((await spaceStatus(p)).helpReason, null, "a later take-over does not show the old reason");
});

test("requestHelp refuses a missing reason or a malformed condition before handing anything over", async () => {
  const { p, id, run, task } = await fakeSpace();
  await assert.rejects(task.requestHelp(""), /needs a reason/);
  await assert.rejects(task.requestHelp(REASON, { until: /** @type {any} */ ({ text: "done" }) }), /until is/);
  await assert.rejects(task.requestHelp(REASON, { timeout: 0 }), /timeout/);
  assert.equal(readControl(p, id), null);
  await run.dispose();
});

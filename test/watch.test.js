// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import { test } from "node:test";
import { appendAction } from "../src/actions.js";
import { newLines, watchSpace } from "../src/watch.js";
import { createSpace, ensureDirs, finishSpace, paths, writeControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

/** A port nothing listens on, so the browser reads as stopped. */
async function freePort() {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  await new Promise((r) => server.close(r));
  return port;
}

const line = (/** @type {number} */ i) => ({ t: new Date(1_800_000_000_000 + i).toISOString(), page: "p1", action: "click", label: `step ${i}`, target: "#b", outcome: "ok", receipt: null, cursor: null });

test("newLines sends what follows the last line sent, and starts over when the file was replaced", () => {
  assert.deepEqual(newLines([], ["a", "b"]), { lines: ["a", "b"], reset: false });
  assert.deepEqual(newLines(["a", "b"], ["a", "b", "c"]), { lines: ["c"], reset: false });
  assert.deepEqual(newLines(["a", "b"], ["b", "c", "d"]), { lines: ["c", "d"], reset: false }, "the oldest line dropped at the cap");
  assert.deepEqual(newLines(["a", "b"], ["x"]), { lines: ["x"], reset: true });
  assert.deepEqual(newLines(["a"], []), { lines: [], reset: true });
});

test("watch reports the space, each new action once, state changes, a preview error once, and ends when the space finishes", async (t) => {
  const p = paths(tempDir("baton-watch-"));
  ensureDirs(p);
  const r = createSpace(p, "watched", "Claude");
  appendAction(p, r.id, line(1));
  /** @type {any[]} */
  const events = [];
  let stop = () => {};
  const stopped = new Promise((res) => (stop = () => res(undefined)));
  const watching = watchSpace(p, await freePort(), r.id, 960, { emit: (e) => events.push(e), stopped: /** @type {Promise<void>} */ (stopped) });
  const until = async (/** @type {() => boolean} */ ok) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((res) => setTimeout(res, 50));
    assert.ok(ok(), JSON.stringify(events.map((e) => e.type)));
  };
  t.after(stop);

  await until(() => events.some((e) => e.type === "preview-error"));
  assert.deepEqual(events.find((e) => e.type === "state").space.state, "idle");
  assert.deepEqual(events.find((e) => e.type === "actions").actions.map((/** @type {any} */ a) => a.label), ["step 1"]);
  assert.equal(events.find((e) => e.type === "preview-error").error.code, "browser-unavailable");

  appendAction(p, r.id, line(2));
  appendAction(p, r.id, line(3));
  writeControl(p, r.id, "user");
  await until(() => events.filter((e) => e.type === "state").length === 2);
  assert.deepEqual(events.filter((e) => e.type === "actions").flatMap((e) => e.actions.map((/** @type {any} */ a) => a.label)), ["step 1", "step 2", "step 3"], "no line twice");
  assert.equal(events.filter((e) => e.type === "state").at(-1).space.state, "waiting");

  finishSpace(p, r.id);
  await watching;
  assert.equal(events.at(-1).type, "finished");
  assert.equal(events.filter((e) => e.type === "preview-error").length, 1, "the same preview error is reported once");
});

test("watch ends when its reader goes away", async () => {
  const p = paths(tempDir("baton-watch-"));
  ensureDirs(p);
  const r = createSpace(p, "watched", "Claude");
  let stop = () => {};
  const stopped = new Promise((res) => (stop = () => res(undefined)));
  const watching = watchSpace(p, await freePort(), r.id, 960, { emit: () => {}, stopped: /** @type {Promise<void>} */ (stopped) });
  await new Promise((res) => setTimeout(res, 100));
  const started = Date.now();
  stop();
  await watching;
  assert.ok(Date.now() - started < 500, "returned promptly");
});

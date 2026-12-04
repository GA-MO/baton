// @ts-check
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SpaceBusyError, acquireLease, createSpace, ensureDirs, finishSpace, hasBaseline, loadSpace, parseSpaceRecord, paths, readBaseline, reconcile, removeBaseline, saveSpace, writeBaseline } from "../src/store.js";
import { POSIX_MODES, tempDir } from "./tmp.js";

function tmpHome() {
  const p = paths(tempDir("baton-test-"));
  ensureDirs(p);
  return p;
}

test("ids count up and a finished id is never handed out again", () => {
  const p = tmpHome();
  assert.equal(createSpace(p, "a").id, 1);
  assert.equal(createSpace(p, "b").id, 2);
  finishSpace(p, 2);
  assert.equal(createSpace(p, "c").id, 3);
  assert.deepEqual(loadSpace(p, 2), { state: "finished" });
  assert.deepEqual(loadSpace(p, 9), { state: "missing" });
});

test("concurrent creators in separate processes never share an id", async () => {
  const p = tmpHome();
  const store = new URL("../src/store.js", import.meta.url).href;
  const script = `const s = await import(${JSON.stringify(store)}); const p = s.paths(process.argv[1]); for (let i = 0; i < 5; i++) console.log(s.createSpace(p, "x").id);`;
  const runs = Array.from({ length: 8 }, () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, p.home]);
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("exit", () => resolve(out.trim().split("\n").map(Number)));
    }),
  );
  const ids = (await Promise.all(runs)).flat();
  assert.equal(ids.length, 40);
  assert.equal(new Set(ids).size, 40);
  assert.equal(fs.readdirSync(p.spaces).filter((f) => f.endsWith(".json")).length, 40);
});

test("a live lease blocks a second holder; release frees it", () => {
  const p = tmpHome();
  const lease = acquireLease(p, 1);
  assert.throws(() => acquireLease(p, 1), (e) => e instanceof SpaceBusyError && e.holderPid === process.pid);
  lease.release();
  acquireLease(p, 1).release();
});

test("a lease left by a dead process is reclaimed", () => {
  const p = tmpHome();
  const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
  fs.writeFileSync(path.join(p.spaces, "1.lease"), dead.stdout.trim());
  const lease = acquireLease(p, 1);
  assert.equal(fs.readFileSync(path.join(p.spaces, "1.lease"), "utf8"), String(process.pid));
  lease.release();
  assert.equal(fs.existsSync(path.join(p.spaces, "1.lease")), false);
});

test("release does not delete a lease another process now holds", () => {
  const p = tmpHome();
  const lease = acquireLease(p, 1);
  fs.writeFileSync(path.join(p.spaces, "1.lease"), "1");
  lease.release();
  assert.equal(fs.readFileSync(path.join(p.spaces, "1.lease"), "utf8"), "1");
});

test("records round-trip and reconcile drops pages whose tab is gone", () => {
  const p = tmpHome();
  const r = createSpace(p, "trello");
  const record = { ...r, nextLabel: 3, pages: [{ label: "p1", targetId: "T1", origin: /** @type {const} */ ("agent") }, { label: "p2", targetId: "T2", origin: /** @type {const} */ ("popup") }] };
  saveSpace(p, record);
  const loaded = loadSpace(p, r.id);
  assert.equal(loaded.state, "live");
  if (loaded.state !== "live") return;
  assert.deepEqual(loaded.record, record);
  const live = reconcile(loaded.record, new Set(["T2"]));
  assert.deepEqual(live.pages.map((pg) => pg.label), ["p2"]);
  assert.equal(live.nextLabel, 3, "labels are never reused, even after a page disappears");
});

test("a ref table from before baton named refs is retired, and new names start above its numbers", () => {
  const legacy = { url: "u", loaderId: "L", processNonce: "A", refs: { e5: {}, f1e85: {} } };
  const old = { id: 3, name: "x", nextLabel: 2, pages: [{ label: "p1", targetId: "T", origin: "agent", refs: legacy }] };
  const refs = parseSpaceRecord(JSON.stringify(old), 3).pages[0].refs;
  assert.deepEqual(refs?.refs, {});
  assert.equal(refs?.next, 86);
});

test("a snapshot baseline is private to the user and goes with its page or its space", () => {
  const p = tmpHome();
  const base = { url: "https://example.com/", loaderId: "L1", scope: "full_page", takenAt: 1, lines: ['- heading "Orders" [@e2]'] };
  writeBaseline(p, 1, "p1", base);
  writeBaseline(p, 1, "p2", base);
  writeBaseline(p, 11, "p1", base);
  assert.deepEqual(readBaseline(p, 1, "p1"), base);
  const file = /** @type {string} */ (fs.readdirSync(p.spaces).find((f) => f.startsWith("1.p1.")));
  if (POSIX_MODES) assert.equal(fs.statSync(path.join(p.spaces, file)).mode & 0o777, 0o600);
  removeBaseline(p, 1, "p2");
  assert.equal(hasBaseline(p, 1, "p2"), false);
  finishSpace(p, 1);
  assert.equal(hasBaseline(p, 1, "p1"), false);
  assert.equal(hasBaseline(p, 11, "p1"), true, "space 11 keeps its own");
  fs.writeFileSync(path.join(p.spaces, "11.p1.snapshot.json"), '{"lines": 3}');
  assert.equal(readBaseline(p, 11, "p1"), undefined, "a damaged baseline counts as none");
});

// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { lastRenderHang, recordRenderHang } from "../src/render-hang.js";
import { status } from "../src/status.js";
import { ensureDirs, paths } from "../src/store.js";
import { POSIX_MODES, tempDir } from "./tmp.js";

function home() {
  const p = paths(tempDir("baton-hang-"));
  ensureDirs(p);
  return p;
}

/** A port nothing listens on. */
async function freePort() {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  await new Promise((r) => server.close(r));
  return port;
}

/** A port that accepts connections and never answers, like a Chrome whose browser process hangs. */
async function silentPort() {
  const server = net.createServer((s) => s.on("error", () => {}).resume());
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  return { server, port: /** @type {net.AddressInfo} */ (server.address()).port };
}

test("a Chrome that does not answer at all still leaves evidence that says so, within 2 s", async () => {
  const p = home();
  const { server, port } = await silentPort();
  try {
    const started = Date.now();
    const file = await recordRenderHang(p, { pid: 2 ** 22 + 7, port }, { ok: false, ms: 10_004, title: "" });
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
    assert.equal(path.dirname(file), p.diagnostics);
    if (POSIX_MODES) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const e = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(e.check, { waitedMs: 10_004, title: "", error: null });
    assert.deepEqual(e.processes, [], "no Chrome runs on this profile");
    assert.match(e.chrome.version.error, /no answer/);
    assert.match(e.targets.error, /no answer/);
    assert.equal(e.chrome.uptime, null);
    assert.match(e.chrome.versionOnDisk, /^\d+\.\d+\.\d+\.\d+$/, "the version of Chrome.app on disk");
    assert.ok(e.memory.totalMB > 0 && e.memory.freeMB >= 0 && e.memory.freeMB <= e.memory.totalMB);
    assert.deepEqual(e.systemLog, [], "no pids to read the log of");
    assert.equal(e.at, lastRenderHang(p)?.at);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("a check that failed with a CDP error keeps the error, and a check that never made its page has no title", async () => {
  const p = home();
  const file = await recordRenderHang(p, { pid: process.pid, port: await freePort() }, { ok: false, ms: 37, error: "Target.createTarget: the CDP connection closed" });
  const e = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(e.check, { waitedMs: 37, title: null, error: "Target.createTarget: the CDP connection closed" });
  assert.match(e.targets.error, /ECONNREFUSED/);
});

test("evidence says whether it is of the Chrome a restart replaced, and names the file saved before it", async () => {
  const p = home();
  const port = await freePort();
  const first = await recordRenderHang(p, { pid: 2 ** 22 + 7, port }, { ok: false, ms: 10_000, title: "" });
  assert.equal(JSON.parse(fs.readFileSync(first, "utf8")).afterRestart, null);
  const second = await recordRenderHang(p, { pid: 2 ** 22 + 8, port }, { ok: false, ms: 10_000, title: "" }, { previous: first });
  assert.deepEqual(JSON.parse(fs.readFileSync(second, "utf8")).afterRestart, { previous: first });
  assert.equal(lastRenderHang(p)?.file, second);
  const unsaved = await recordRenderHang(p, { pid: 2 ** 22 + 9, port }, { ok: false, ms: 10_000, title: "" }, { previous: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(unsaved, "utf8")).afterRestart, { previous: null }, "after a restart whose first save failed");
});

test("only the newest 20 evidence files are kept, and other files in the directory are left alone", async () => {
  const p = home();
  fs.mkdirSync(p.diagnostics);
  const names = Array.from({ length: 25 }, (_, i) => `render-hang-2026-10-${String(i + 1).padStart(2, "0")}T01-02-03-004Z.json`);
  for (const n of names) fs.writeFileSync(path.join(p.diagnostics, n), "{}");
  fs.writeFileSync(path.join(p.diagnostics, "notes.txt"), "mine");
  fs.writeFileSync(path.join(p.diagnostics, "render-hang-copy.json"), "{}");
  fs.mkdirSync(path.join(p.diagnostics, "render-hang-2099-01-01T00-00-00-000Z.json"));

  const file = await recordRenderHang(p, { pid: 2 ** 22 + 7, port: await freePort() }, { ok: false, ms: 10_000, title: "" });
  const left = fs.readdirSync(p.diagnostics).sort();
  assert.deepEqual(left.filter((n) => names.includes(n)), names.slice(-19), "the oldest six went");
  assert.ok(left.includes(path.basename(file)));
  assert.ok(left.includes("notes.txt") && left.includes("render-hang-copy.json") && left.includes("render-hang-2099-01-01T00-00-00-000Z.json"));
  assert.deepEqual(lastRenderHang(p), { at: JSON.parse(fs.readFileSync(file, "utf8")).at, file }, "a directory with an evidence name is not the latest");
});

test("status shows the latest render hang, and null when there has been none", async () => {
  const p = home();
  const port = await freePort();
  assert.equal((await status(p, port)).lastRenderHang, null, "no diagnostics directory yet");
  fs.mkdirSync(p.diagnostics);
  fs.writeFileSync(path.join(p.diagnostics, "render-hang-2026-10-30T13-45-12-345Z.json"), "{}");
  fs.writeFileSync(path.join(p.diagnostics, "render-hang-2026-10-29T23-59-59-999Z.json"), "{}");
  assert.deepEqual((await status(p, port)).lastRenderHang, {
    at: "2026-10-30T13:45:12.345Z",
    file: path.join(p.diagnostics, "render-hang-2026-10-30T13-45-12-345Z.json"),
  });
});

test("a diagnostics path that is not a directory fails the save, which the restart reports, and status reads it as no hang", async () => {
  const p = home();
  fs.writeFileSync(p.diagnostics, "not a directory");
  await assert.rejects(recordRenderHang(p, { pid: 2 ** 22 + 7, port: await freePort() }, { ok: false, ms: 10_000, title: "" }), /EEXIST|ENOTDIR/);
  assert.equal(lastRenderHang(p), null);
});

test("an unreadable diagnostics directory shows as an error in status and leaves the rest of status working", { skip: !POSIX_MODES && "Windows has no mode bits that make a folder unreadable" }, async () => {
  const p = home();
  fs.mkdirSync(p.diagnostics, { mode: 0o000 });
  try {
    const s = await status(p, await freePort());
    assert.match(s.lastRenderHang.error, /cannot read .*diagnostics: EACCES/);
    assert.equal(s.browser.state, "stopped");
  } finally {
    fs.chmodSync(p.diagnostics, 0o700);
  }
});

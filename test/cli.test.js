// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BOOKMARKS, scratch, writeHistory } from "./chrome-fixtures.js";
import { baton } from "./cli-helper.js";
import { platform } from "../src/platform/index.js";
import { acquireLease, createSpace, ensureDirs, loadSpace, paths, readControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

test("with --json, errors are one JSON object on stdout and keep their exit codes", () => {
  const cases = [
    { args: ["status", "--bogus", "--json"], env: {}, code: "usage", exit: 2 },
    { args: ["import", "--all", "--only", "a.com", "--json"], env: {}, code: "usage", exit: 2 },
    { args: ["nonsense", "--json"], env: {}, code: "usage", exit: 2 },
    { args: ["status", "--json"], env: { BATON_PORT: "nope" }, code: "browser-unavailable", exit: 3 },
  ];
  for (const c of cases) {
    const r = baton(c.args, c.env);
    assert.equal(r.status, c.exit, c.args.join(" "));
    const body = r.json();
    assert.deepEqual(Object.keys(body), ["error"], c.args.join(" "));
    assert.equal(body.error.code, c.code, c.args.join(" "));
    assert.equal(typeof body.error.message, "string");
    assert.ok(body.error.message.length > 0);
    assert.equal(r.stderr, "", "nothing on stderr in JSON mode");
  }
});

test("baton space: takeover and release toggle user control, stop is final and finishes an unheld space", () => {
  const home = tempDir("baton-cli-");
  const p = paths(home);
  ensureDirs(p);
  const free = createSpace(p, "free").id;
  const held = createSpace(p, "held").id;
  const lease = acquireLease(p, held);
  const space = (/** @type {number} */ id, /** @type {string} */ action) => {
    const r = baton(["space", String(id), action, "--json"], { BATON_HOME: home });
    return { status: r.status, body: r.json() };
  };
  assert.deepEqual(space(free, "takeover"), { status: 0, body: { id: free, control: "user" } });
  assert.deepEqual(space(free, "takeover"), { status: 0, body: { id: free, control: "user" } });
  assert.equal(readControl(p, free), "user");
  assert.deepEqual(space(free, "release"), { status: 0, body: { id: free, control: null } });
  assert.equal(readControl(p, free), null);
  assert.deepEqual(space(free, "stop"), { status: 0, body: { id: free, control: "stopped" } });
  assert.deepEqual(loadSpace(p, free), { state: "finished" }, "nobody held it, so stop finished it");
  assert.deepEqual(space(free, "stop"), { status: 0, body: { id: free, control: "stopped" } }, "stop is idempotent");
  assert.deepEqual(space(free, "takeover"), { status: 1, body: { error: { code: "not-found", message: `task space ${free} is finished` } } });

  assert.deepEqual(space(held, "stop"), { status: 0, body: { id: held, control: "stopped" } });
  assert.equal(loadSpace(p, held).state, "live", "the lease holder finishes it, not the CLI");
  assert.deepEqual(space(held, "release"), { status: 0, body: { id: held, control: "stopped" } }, "release never clears stopped");
  assert.deepEqual(space(held, "takeover"), { status: 0, body: { id: held, control: "stopped" } }, "takeover never replaces stopped");
  lease.release();

  assert.equal(space(99, "takeover").body.error.code, "not-found");
  const shown = space(held, "show");
  assert.equal(shown.status, 1);
  assert.equal(shown.body.error.code, "not-found", "no browser, so no page to show");
  for (const args of [["space", "x", "takeover"], ["space", "1", "pause"], ["space", "1"]]) {
    const r = baton([...args, "--json"], { BATON_HOME: home });
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.json().error.code, "usage");
  }
});

test("import --json reports a count per item, null for items the profile lacks, and status shows the import", () => {
  const s = scratch();
  try {
    writeHistory(path.join(s.profile, "History"));
    fs.writeFileSync(path.join(s.profile, "Bookmarks"), JSON.stringify(BOOKMARKS));
    const r = baton(["import", "--only", "trello.com", "--chrome-dir", s.chromeDir, "--stop-browser", "--json"], { BATON_HOME: s.p.home });
    assert.equal(r.status, 0, r.stderr);
    const { signIns } = platform;
    const unavailable = signIns.copied ? {} : { unavailable: { cookies: `${signIns.why}. ${signIns.instead}` } };
    assert.deepEqual(r.json(), { items: { cookies: null, history: 2, favicons: null, topSites: null, bookmarks: 2, indexedDB: null }, ...unavailable });
    const st = baton(["status", "--json"], { BATON_HOME: s.p.home }).json();
    assert.equal(st.imported.from, "Default");
    assert.deepEqual(st.imported.filter, { kind: "only", domains: ["trello.com"] });
    assert.ok(Date.now() - Date.parse(st.imported.at) < 60_000, st.imported.at);
  } finally {
    s.cleanup();
  }
});

test("without --json, errors stay on stderr as text", () => {
  const r = baton(["status", "--bogus"]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^baton: /);
});

test("doctor refuses unknown options, arguments and relative or empty directories before checking anything", () => {
  for (const args of [["--bogus"], ["--fix=yes"], ["extra"], ["--home-dir", ""], ["--home-dir", "rel/home"], ["--chrome-app", "Chrome.app"], ["--chrome-dir", ""], ["--apps-dir", "."]]) {
    const r = baton(["doctor", ...args]);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
  }
  const json = baton(["doctor", "--json", "--home-dir", "x"]);
  assert.equal(json.status, 2);
  assert.deepEqual(json.json(), { error: { code: "usage", message: "--home-dir must be an absolute path" } });
});

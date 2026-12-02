import { test } from "node:test";
import assert from "node:assert/strict";
import { accessCheckCommand, canImport, commandFor, importCounts, initialState, phaseIndex, reduce, restartNotes, setupRows, siteRows } from "../ui/lib/onboarding.js";

const PROFILES = [
  { dir: "Default", name: "work", lastUsed: false },
  { dir: "Profile 1", name: "Personal", lastUsed: true },
];
const SITES = [
  { domain: "trello.com", visits: 412 },
  { domain: "kasikornbank.com", visits: 30 },
  { domain: "github.com", visits: 200 },
];
const AGENTS = [
  { id: "claude-code", name: "Claude Code", kind: "skill", detected: true, installed: false },
  { id: "codex", name: "Codex", kind: "skill", detected: false, installed: false },
  { id: "cursor", name: "Cursor", kind: "skill", detected: true, installed: true },
];

const run = (state, ...events) => events.reduce(reduce, state);

function atSites(previousImport = null) {
  return run(initialState("import", previousImport), { type: "loaded", data: PROFILES }, { type: "next" }, { type: "loaded", data: SITES });
}

test("the import flow starts by loading profiles and preselects the last used one", () => {
  const s0 = initialState();
  assert.deepEqual(commandFor(s0), ["profiles", "--json"]);
  const s1 = reduce(s0, { type: "loaded", data: PROFILES });
  assert.equal(s1.step, "profile");
  assert.equal(s1.from, "Profile 1");
  assert.equal(commandFor(s1), null);
});

test("choosing a profile loads that profile's sites", () => {
  const s = run(initialState(), { type: "loaded", data: PROFILES }, { type: "selectProfile", dir: "Default" }, { type: "next" });
  assert.deepEqual(commandFor(s), ["sites", "--from", "Default", "--json"]);
});

test("All sites except is the default and pre-checks sensitive sites", () => {
  const s = atSites();
  assert.equal(s.mode, "except");
  assert.deepEqual([...s.excluded], ["kasikornbank.com"]);
  assert.ok(canImport(s));
});

test("import arguments follow the chosen mode and checkboxes", () => {
  let s = run(atSites(), { type: "toggleSite", domain: "github.com" }, { type: "next" });
  assert.equal(s.step, "importing");
  assert.deepEqual(commandFor(s), ["import", "--all", "--except", "github.com,kasikornbank.com", "--from", "Profile 1", "--stop-browser", "--json"]);

  s = run(atSites(), { type: "toggleSite", domain: "kasikornbank.com" }, { type: "next" });
  assert.deepEqual(commandFor(s), ["import", "--all", "--from", "Profile 1", "--stop-browser", "--json"]);

  s = run(atSites(), { type: "setMode", mode: "only" }, { type: "toggleSite", domain: "trello.com" }, { type: "next" });
  assert.deepEqual(commandFor(s), ["import", "--only", "trello.com", "--from", "Profile 1", "--stop-browser", "--json"]);
});

test("Only these sites with nothing checked cannot import", () => {
  const s = run(atSites(), { type: "setMode", mode: "only" }, { type: "next" });
  assert.equal(s.step, "sites");
  assert.equal(canImport(s), false);
});

test("switching modes keeps each mode's own checkboxes", () => {
  const s = run(atSites(), { type: "setMode", mode: "only" }, { type: "toggleSite", domain: "trello.com" }, { type: "setMode", mode: "except" });
  assert.deepEqual([...s.excluded], ["kasikornbank.com"]);
  assert.deepEqual([...s.included], ["trello.com"]);
});

test("importing again restores the previous filter and profile", () => {
  const s = atSites({ from: "Default", filter: { kind: "all", except: ["github.com"] } });
  assert.equal(s.from, "Default");
  assert.deepEqual([...s.excluded], ["github.com"]);
  const only = atSites({ from: "Default", filter: { kind: "only", domains: ["trello.com"] } });
  assert.equal(only.mode, "only");
  assert.deepEqual([...only.included], ["trello.com"]);
});

test("a finished import shows counts, then agents load with detected ones chosen", () => {
  let s = run(atSites(), { type: "next" }, { type: "loaded", data: { items: { cookies: 812, history: 1196 } } });
  assert.equal(s.step, "imported");
  assert.equal(s.items.cookies, 812);
  s = run(s, { type: "next" });
  assert.deepEqual(commandFor(s), ["agents", "--json"]);
  s = reduce(s, { type: "loaded", data: AGENTS });
  assert.deepEqual([...s.chosen].sort(), ["claude-code", "cursor"]);
});

test("setup installs for the checked agents, in list order, with --cli", () => {
  let s = run(initialState("agents"), { type: "loaded", data: AGENTS }, { type: "toggleAgent", id: "codex" }, { type: "toggleAgent", id: "cursor" }, { type: "next" });
  assert.deepEqual(commandFor(s), ["setup", "--agents", "claude-code,codex", "--cli", "--json"]);
  s = run(initialState("agents"), { type: "loaded", data: AGENTS }, { type: "toggleAgent", id: "claude-code" }, { type: "toggleAgent", id: "cursor" }, { type: "next" });
  assert.deepEqual(commandFor(s), ["setup", "--agents", "", "--cli", "--json"], "no agent checked must not mean every detected agent");
  s = reduce(s, { type: "loaded", data: { ok: true } });
  assert.equal(s.step, "done");
  assert.equal(phaseIndex(s), 4);
});

test("Set up agents starts at the agents step without importing", () => {
  const s = initialState("agents");
  assert.equal(s.step, "loadingAgents");
  assert.equal(phaseIndex(s), 3);
});

test("a failed import offers retry of the import and back to the site list", () => {
  const failed = run(atSites(), { type: "next" }, { type: "failed", message: "Chrome is running" });
  assert.equal(failed.step, "error");
  assert.equal(failed.error.message, "Chrome is running");
  assert.equal(phaseIndex(failed), 2);
  assert.equal(reduce(failed, { type: "retry" }).step, "importing");
  assert.equal(reduce(failed, { type: "back" }).step, "sites");
});

test("events a step does not accept leave the state unchanged", () => {
  const s = atSites();
  assert.equal(reduce(s, { type: "loaded", data: [] }), s);
  const importing = reduce(s, { type: "next" });
  assert.equal(reduce(importing, { type: "toggleSite", domain: "trello.com" }), importing, "checkboxes freeze during import");
  assert.equal(reduce(importing, { type: "next" }), importing, "no second import while one runs");
});

test("import counts show a dash for items the source profile lacks, and keep zero", () => {
  const counts = Object.fromEntries(importCounts({ cookies: 812, history: 0, bookmarks: null }).map((c) => [c.key, c.value]));
  assert.equal(counts.cookies, "812");
  assert.equal(counts.history, "0");
  assert.equal(counts.bookmarks, "—");
  assert.equal(counts.indexedDB, "—");
});

test("setup rows name each agent, flag conflicts, and include the command-line tool", () => {
  const rows = setupRows(
    {
      agents: [
        { id: "claude-code", kind: "skill", path: "~/.claude/skills/baton", result: "installed", restart: null },
        { id: "cursor", kind: "skill", path: "~/.cursor/skills/baton", result: "conflict", restart: null },
      ],
      cli: { path: "~/.local/bin/baton", result: "unchanged" },
    },
    AGENTS,
  );
  assert.deepEqual(rows.map((r) => [r.name, r.conflict, r.path]), [
    ["Claude Code", false, "~/.claude/skills/baton"],
    ["Cursor", true, "~/.cursor/skills/baton"],
    ["Command-line tool", false, "~/.local/bin/baton"],
  ]);
  assert.equal(rows[2].status, "Already set up");
});

test("Claude Desktop asks for a restart only when setup changed its config", () => {
  const desktop = (result, restart) => ({ agents: [{ id: "claude-desktop", kind: "mcp", path: "~/Library/Application Support/Claude/claude_desktop_config.json", result, restart }], cli: null });
  assert.deepEqual(restartNotes(desktop("installed", "Claude Desktop")), ["Quit and reopen Claude Desktop to load Baton."]);
  assert.deepEqual(restartNotes(desktop("unchanged", null)), []);
});

test("site rows show Use or Keep out for the current mode", () => {
  const use = (s) => Object.fromEntries(siteRows(s).map((r) => [r.domain, r.use]));
  const except = atSites();
  assert.deepEqual(use(except), { "trello.com": true, "kasikornbank.com": false, "github.com": true });
  const only = run(except, { type: "setMode", mode: "only" }, { type: "toggleSite", domain: "github.com" });
  assert.deepEqual(use(only), { "trello.com": false, "kasikornbank.com": false, "github.com": true });
  const rows = siteRows(except);
  assert.equal(rows[0].share, 1);
  assert.equal(rows[1].reason, "Bank");
});

const DENIED = { type: "failed", kind: "needs-full-disk-access", message: "EPERM: operation not permitted" };

test("a Full Disk Access denial shows the permission step, which keeps checking and advances once Chrome is readable", () => {
  const blocked = reduce(initialState(), DENIED);
  assert.equal(blocked.step, "fullDiskAccess");
  assert.equal(phaseIndex(blocked), 0);
  assert.equal(commandFor(blocked), null);
  assert.deepEqual(accessCheckCommand(blocked), ["profiles", "--json"]);

  assert.equal(reduce(blocked, { ...DENIED, at: 0 }), blocked);

  const granted = reduce(blocked, { type: "loaded", data: PROFILES });
  assert.equal(granted.step, "profile");
  assert.equal(granted.from, "Profile 1");
  assert.equal(granted.access, null);
});

test("the permission step stands in for whichever Chrome read was denied", () => {
  const blocked = run(initialState(), { type: "loaded", data: PROFILES }, { type: "next" }, DENIED);
  assert.equal(blocked.step, "fullDiskAccess");
  assert.equal(phaseIndex(blocked), 1);
  assert.deepEqual(accessCheckCommand(blocked), ["sites", "--from", "Profile 1", "--json"]);
  assert.equal(reduce(blocked, { type: "loaded", data: SITES }).step, "sites");
});

test("a different failure while checking shows the generic error for the blocked step", () => {
  const s = run(initialState(), DENIED, { type: "failed", kind: "generic", message: "Chrome is not installed" });
  assert.equal(s.step, "error");
  assert.equal(s.error.message, "Chrome is not installed");
  assert.equal(reduce(s, { type: "retry" }).step, "loadingProfiles");
});

test("Baton offers to relaunch only after checks keep failing for 20 s once the user is back", () => {
  const blocked = reduce(initialState(), DENIED);
  assert.equal(reduce(blocked, { ...DENIED, at: 60_000 }).access.offerRelaunch, false);

  const back = reduce(blocked, { type: "returned", at: 1_000 });
  assert.equal(reduce(back, { ...DENIED, at: 20_999 }).access.offerRelaunch, false);
  const stuck = reduce(back, { ...DENIED, at: 21_000 });
  assert.equal(stuck.access.offerRelaunch, true);
  assert.equal(reduce(stuck, { type: "loaded", data: PROFILES }).step, "profile");
});

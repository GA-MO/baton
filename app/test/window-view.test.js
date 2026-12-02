import { test } from "node:test";
import assert from "node:assert/strict";
import { statusView } from "../ui/lib/status-view.js";
import {
  actionsKey,
  mergeActions,
  agentRows,
  cursorIsCurrent,
  cursorPlacement,
  cursorTag,
  elapsed,
  pickSelection,
  pollPlan,
  sidebarSpaces,
  sitesView,
  spaceDetail,
  timelineRows,
  timelineSummary,
} from "../ui/lib/window-view.js";

const NOW = Date.parse("2026-10-15T07:02:41.000Z");
const ago = (s) => new Date(NOW - s * 1000).toISOString();

const raw = (id, state, extra = {}) => ({
  id,
  name: `task ${id}`,
  state,
  control: state === "waiting" ? "user" : state === "stopped" ? "stopped" : null,
  leasePid: state === "running" ? 4400 + id : null,
  pages: [{ label: "p1", targetId: `T${id}`, url: `https://backoffice.example.com/plan/${id}`, title: `Page ${id}` }],
  updatedAt: ago(1),
  agent: "Claude",
  startedAt: ago(41),
  lastAction: null,
  helpReason: null,
  ...extra,
});
const view = (spaces) => statusView({ home: "/h", browser: { state: "running", rssMB: 600 }, spaces, imported: null });

test("polls the live space only while the window is visible", () => {
  assert.deepEqual(pollPlan(true, "running"), { preview: 2000, actions: 1000 });
  assert.deepEqual(pollPlan(true, "waiting"), { preview: 2000, actions: 1000 });
  assert.equal(pollPlan(false, "running"), null, "hidden window polls nothing");
  assert.equal(pollPlan(true, "idle"), null);
  assert.equal(pollPlan(true, "stopped"), null);
});

test("elapsed time reads m:ss under an hour and h:mm:ss over it", () => {
  assert.equal(elapsed(ago(41), NOW), "0:41");
  assert.equal(elapsed(ago(12 * 60 + 5), NOW), "12:05");
  assert.equal(elapsed(ago(3723), NOW), "1:02:03");
  assert.equal(elapsed(ago(-5), NOW), "0:00", "a clock ahead of ours never shows negative time");
  assert.equal(elapsed(null, NOW), null);
  assert.equal(elapsed("not a date", NOW), null);
});

test("sidebar lists waiting spaces first, with a clock only on running and waiting ones", () => {
  const rows = sidebarSpaces(view([raw(1, "idle", { startedAt: ago(1250) }), raw(2, "running"), raw(3, "waiting", { startedAt: ago(190) }), raw(4, "stopped")]), NOW);
  assert.deepEqual(
    rows.map((r) => [r.id, r.tone, r.time]),
    [[3, "you", "3:10"], [2, "agent", "0:41"], [1, "idle", null], [4, "stopped", null]],
  );
});

test("selection keeps the chosen space and falls back to the first when it goes away", () => {
  const spaces = [{ id: 3 }, { id: 2 }];
  assert.equal(pickSelection(spaces, 2), 2);
  assert.equal(pickSelection(spaces, 9), 3);
  assert.equal(pickSelection(spaces, null), 3);
  assert.equal(pickSelection([], 2), null);
});

test("running header: pill with clock, agent, site, page count and every control", () => {
  const space = view([raw(7, "running", { pages: [...raw(7, "running").pages, { label: "p2", url: "https://backoffice.example.com/login", title: "Login" }] })]).spaces[0];
  const d = spaceDetail(space, NOW);
  assert.equal(d.pill, "Running 0:41");
  assert.equal(d.agent, "Claude");
  assert.equal(d.site, "backoffice.example.com");
  assert.equal(d.pageCount, "2 pages");
  assert.equal(d.handoff.action, "takeover");
  assert.equal(d.canStop, true);
  assert.equal(d.canShow, true);
  assert.equal(d.helpReason, null);
  assert.equal(d.live, true);
});

test("waiting header carries the help reason and the Return to agent switch", () => {
  const d = spaceDetail(view([raw(8, "waiting", { startedAt: ago(190), helpReason: "Enter the OTP" })]).spaces[0], NOW);
  assert.equal(d.pill, "Waiting for you 3:10");
  assert.equal(d.helpReason, "Enter the OTP");
  assert.equal(d.handoff.action, "release");
});

test("after a take-over, with no help reason, the header says the user drives", () => {
  const d = spaceDetail(view([raw(8, "waiting", { startedAt: ago(190) })]).spaces[0], NOW);
  assert.equal(d.pill, "You're driving 3:10");
  assert.equal(d.tone, "you");
  assert.equal(d.handoff.action, "release");
});

test("idle header has no clock; a space without pages cannot be shown; a stopping one has no controls", () => {
  const idle = spaceDetail(view([raw(9, "idle", { pages: [] })]).spaces[0], NOW);
  assert.equal(idle.pill, "Idle");
  assert.equal(idle.pageCount, "No pages open");
  assert.equal(idle.site, null);
  assert.equal(idle.canShow, false);
  assert.equal(idle.canStop, true);
  assert.equal(idle.live, false);
  const one = spaceDetail(view([raw(5, "idle")]).spaces[0], NOW);
  assert.equal(one.pageCount, "1 page");
  const stopping = spaceDetail(view([raw(4, "stopped")]).spaces[0], NOW);
  assert.equal(stopping.handoff, null);
  assert.equal(stopping.canStop, false);
  assert.equal(stopping.canShow, false);
});

const line = (extra) => ({ t: "2026-10-15T07:02:11.000Z", page: "p1", action: "click", label: "คลิก ค้นหา", target: "button ค้นหา", outcome: "ok", receipt: null, cursor: null, ...extra });

test("timeline rows keep the agent's order and read as the label, or the target without one", () => {
  const rows = timelineRows(
    [line({ action: "goto", label: null, target: "https://backoffice.example.com/plan/search" }), line({ t: "2026-10-15T07:02:15.000Z" }), line({ action: "key", label: null, target: null })],
    { live: true, timeZone: "Asia/Bangkok" },
  );
  assert.deepEqual(rows.map((r) => [r.verb, r.text, r.detail, r.time]), [
    ["goto", "backoffice.example.com", null, "14:02:11"],
    ["click", "คลิก ค้นหา", "button ค้นหา", "14:02:15"],
    ["key", "", null, "14:02:11"],
  ]);
});

test("only the newest row of a live space is fresh", () => {
  const actions = [line({}), line({}), line({})];
  assert.deepEqual(timelineRows(actions, { live: true, timeZone: "UTC" }).map((r) => r.fresh), [false, false, true]);
  assert.deepEqual(timelineRows(actions, { live: false, timeZone: "UTC" }).map((r) => r.fresh), [false, false, false]);
});

test("waits, evaluate and cdp are quiet, and a run of the same quiet action folds into one row", () => {
  const rows = timelineRows(
    [
      line({ action: "wait", target: "load" }),
      line({ action: "wait", target: "text Done" }),
      line({ action: "wait", target: "text Done", t: "2026-10-15T07:02:19.000Z" }),
      line({ action: "evaluate" }),
      line({ action: "click" }),
      line({ action: "wait", outcome: "timeout" }),
      line({ action: "wait" }),
    ],
    { timeZone: "UTC" },
  );
  assert.deepEqual(rows.map((r) => [r.verb, r.quiet, r.count]), [
    ["wait", true, 3],
    ["evaluate", true, 1],
    ["click", false, 1],
    ["wait", true, 1],
    ["wait", true, 1],
  ]);
  assert.equal(rows[0].time, "07:02:19", "a folded row shows its newest time");
});

test("receipts become chips: where the page went, dialogs and popups, and the code of a failed action", () => {
  const [nav, offsite, opened, closed, failed, home] = timelineRows(
    [
      line({ receipt: { url: { from: "https://backoffice.example.com/plan", to: "https://backoffice.example.com/plan/search" }, title: { from: "A", to: "B" } } }),
      line({ receipt: { url: { from: "https://backoffice.example.com/login", to: "https://sso.example.com/auth" } } }),
      line({ receipt: { dialogs: { from: 0, to: 1 }, popups: ["p2"] } }),
      line({ receipt: { dialogs: { from: 3, to: 1 } } }),
      line({ outcome: "timeout" }),
      line({ receipt: { url: { from: "https://news.ycombinator.com/item", to: "https://news.ycombinator.com/" } } }),
    ],
    { timeZone: "UTC" },
  );
  assert.deepEqual(nav.chips, [{ kind: "url", text: "/plan/search" }]);
  assert.deepEqual(offsite.chips, [{ kind: "url", text: "sso.example.com/auth" }]);
  assert.deepEqual(opened.chips, [{ kind: "event", text: "dialog opened" }, { kind: "event", text: "popup p2 opened" }]);
  assert.deepEqual(closed.chips, [{ kind: "event", text: "2 dialogs closed" }]);
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.chips, [{ kind: "error", text: "timeout" }]);
  assert.equal(nav.ok, true);
  assert.deepEqual(home.chips, [{ kind: "url", text: "news.ycombinator.com" }]);
});

const SEARCH = "https://backoffice.example.com/plan/search";
const DETAIL = "https://backoffice.example.com/plan/EP1";
const shot = (url, label = "p1") => ({ label, url, cursor: { x: 10, y: 10, label: "x" } });

test("the cursor shows while the page is still the one its action happened on", () => {
  const typed = [line({ action: "goto", label: null, target: SEARCH, receipt: { url: { from: "about:blank", to: SEARCH } } }), line({ cursor: { x: 1, y: 1 } })];
  assert.equal(cursorIsCurrent(typed, shot(`${SEARCH}?q=EP1`)), true, "no navigation since the click");
  const navigated = [...typed.slice(0, 1), line({ cursor: { x: 1, y: 1 }, receipt: { url: { from: SEARCH, to: DETAIL } } })];
  assert.equal(cursorIsCurrent(navigated, shot(DETAIL)), false, "the click navigated away");
  const later = [...typed, line({ action: "goto", label: null, target: DETAIL, receipt: { url: { from: SEARCH, to: DETAIL } } })];
  assert.equal(cursorIsCurrent(later, shot(DETAIL)), false, "a later goto navigated away");
  const back = [...later, line({ action: "goto", label: null, target: SEARCH, receipt: { url: { from: DETAIL, to: SEARCH } } })];
  assert.equal(cursorIsCurrent(back, shot(SEARCH)), true, "back on the page the click happened on");
});

test("no cursor without a cursor line for the previewed page", () => {
  assert.equal(cursorIsCurrent([line({ cursor: { x: 1, y: 1 } })], { label: "p1", url: SEARCH, cursor: null }), false);
  assert.equal(cursorIsCurrent([line({ cursor: { x: 1, y: 1 } })], shot(SEARCH, "p2")), false, "the cursor line is on another page");
  assert.equal(cursorIsCurrent([], shot(SEARCH)), false, "actions not loaded yet");
});

test("timeline summary counts steps", () => {
  assert.equal(timelineSummary([]), "");
  assert.equal(timelineSummary([line({})]), "1 step");
  assert.equal(timelineSummary([line({}), line({})]), "2 steps");
});

test("cursor tag names the agent and its label", () => {
  assert.equal(cursorTag("Claude", "คลิก ดูรายละเอียด"), "Claude · คลิก ดูรายละเอียด");
  assert.equal(cursorTag("Codex", null), "Codex");
});

const preview = (cursor) => ({ width: 960, height: 600, cursor });
const TAG = { width: 160, height: 24 };

test("cursor scales with the image and accounts for letterboxing", () => {
  assert.deepEqual(cursorPlacement(preview({ x: 480, y: 300 }), { width: 480, height: 300 }, TAG), { x: 240, y: 150, flipX: false, flipY: false });
  // A box taller than 16:10 letterboxes the image vertically: 480x300 image centered in 480x400.
  const tall = cursorPlacement(preview({ x: 0, y: 0 }), { width: 480, height: 400 }, TAG);
  assert.equal(tall.x, 0);
  assert.equal(tall.y, 50);
  // A wider box pillarboxes it: 640x400 image centered in 800x400.
  const wide = cursorPlacement(preview({ x: 960, y: 600 }), { width: 800, height: 400 }, TAG);
  assert.equal(wide.x, 720);
  assert.equal(wide.y, 400);
});

test("the tag flips left near the right edge and above near the bottom edge", () => {
  const box = { width: 960, height: 600 };
  assert.deepEqual(cursorPlacement(preview({ x: 838, y: 519 }), box, TAG), { x: 838, y: 519, flipX: true, flipY: false });
  assert.deepEqual(cursorPlacement(preview({ x: 384, y: 580 }), box, TAG), { x: 384, y: 580, flipX: false, flipY: true });
  assert.equal(cursorPlacement(preview({ x: 960 - 12 - 160, y: 0 }), box, TAG).flipX, false, "a tag that just fits stays right");
});

test("no cursor, or one outside the image, draws nothing", () => {
  const box = { width: 960, height: 600 };
  assert.equal(cursorPlacement(preview(null), box, TAG), null);
  assert.equal(cursorPlacement(preview({ x: 1200, y: 10 }), box, TAG), null);
  assert.equal(cursorPlacement(preview({ x: 10, y: -1 }), box, TAG), null);
  assert.equal(cursorPlacement(null, box, TAG), null);
});

test("sites page shows the import filter: kept-out domains with their reason, or the only-list", () => {
  assert.equal(sitesView(null), null);
  const except = sitesView({ at: "2026-10-14T22:33:51.000Z", from: "Default", filter: { kind: "all", except: ["scb.co.th", "github.com"] } });
  assert.equal(except.summary, "All sites except 2");
  assert.equal(except.listLabel, "Kept out");
  assert.deepEqual(except.rows, [{ domain: "github.com", reason: null }, { domain: "scb.co.th", reason: "Bank" }]);
  assert.equal(sitesView({ from: "Default", filter: { kind: "all", except: [] } }).summary, "All sites");
  const only = sitesView({ from: "Work", filter: { kind: "only", domains: ["trello.com"] } });
  assert.equal(only.summary, "Only 1 site");
  assert.equal(only.listLabel, "Agents use");
  assert.deepEqual(only.rows.map((r) => r.domain), ["trello.com"]);
});

test("agent rows tell installed, found and missing apart", () => {
  const rows = agentRows([
    { id: "claude-code", name: "Claude Code", kind: "skill", detected: true, installed: true, path: "~/.claude/skills/baton" },
    { id: "codex", name: "Codex", kind: "skill", detected: true, installed: false, path: "~/.codex/skills/baton" },
    { id: "cursor", name: "Cursor", kind: "skill", detected: false, installed: false, path: "~/.cursor/skills/baton" },
    { id: "claude-desktop", name: "Claude Desktop", kind: "mcp", detected: true, installed: true, via: "extension", path: "~/Library/Application Support/Claude/claude_desktop_config.json" },
    { id: "claude-desktop", name: "Claude Desktop", kind: "mcp", detected: true, installed: false, via: null, path: "~/Library/Application Support/Claude/claude_desktop_config.json" },
  ]);
  assert.deepEqual(rows.map((r) => r.tone), ["ok", "todo", "absent", "ok", "todo"]);
  assert.deepEqual(rows.map((r) => r.status), [
    "Browser skill installed",
    "Found, browser skill not installed",
    "Not found on this Mac",
    "Baton connector installed (extension)",
    "Found, Baton connector not installed",
  ]);
  assert.equal(rows[0].path, "~/.claude/skills/baton");
});

test("a watch's actions events append to the timeline, replace it on reset, and keep the newest 200", () => {
  const line = (i) => ({ t: new Date(NOW + i).toISOString(), outcome: "ok" });
  let list = mergeActions([], { actions: [line(1), line(2)], reset: false });
  list = mergeActions(list, { actions: [line(3)], reset: false });
  assert.deepEqual(list, [line(1), line(2), line(3)]);
  assert.deepEqual(mergeActions(list, { actions: [line(9)], reset: true }), [line(9)]);
  const long = mergeActions([], { actions: Array.from({ length: 250 }, (_, i) => line(i)), reset: false });
  assert.equal(long.length, 200);
  assert.deepEqual(long[0], line(50));
  assert.notEqual(actionsKey(list), actionsKey(mergeActions(list, { actions: [line(4)], reset: false })), "a new line changes the key");
});

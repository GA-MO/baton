import { test } from "node:test";
import assert from "node:assert/strict";
import { statusView } from "../ui/lib/status-view.js";
import { age, popoverView } from "../ui/lib/popover-view.js";

const NOW = Date.parse("2026-10-16T12:00:00.000Z");
const minutesAgo = (m) => new Date(NOW - m * 60000).toISOString();

const space = (id, state, extra = {}) => ({
  id,
  name: `งาน ${id}`,
  agent: "Claude",
  state,
  startedAt: minutesAgo(id),
  pages: [{ label: "p1", url: `https://example.com/${id}`, title: `Page ${id}` }],
  lastAction: null,
  helpReason: null,
  ...extra,
});

const view = (spaces, browser = { state: "running", rssMB: 612 }) => popoverView(statusView({ browser, spaces, imported: {} }), NOW);
const ids = (list) => list.map((s) => s.id);

test("a help request leads with the agent's question and opens Baton at the space", () => {
  const [item] = view([space(1, "waiting", { helpReason: "ใส่รหัส OTP 6 หลักที่ส่งไปที่เบอร์ ***-***-4821 แล้วกดยืนยัน" })]).attention;
  assert.equal(item.kind, "help");
  assert.equal(item.line, "Claude asks: ใส่รหัส OTP 6 หลักที่ส่งไปที่เบอร์ ***-***-4821 แล้วกดยืนยัน", "the reason is never cut");
  assert.equal(item.age, "1m");
  assert.deepEqual(item.primary, { action: "open", label: "Open and help" });
  assert.deepEqual(item.secondary, { action: "release", label: "Return to agent" });
});

test("after Take over the item returns the space to the agent first and shows the page second", () => {
  const [item] = view([space(4, "waiting")]).attention;
  assert.equal(item.kind, "driving");
  assert.equal(item.line, "You're driving · Claude paused");
  assert.equal(item.age, "4m");
  assert.deepEqual(item.primary, { action: "release", label: "Return to agent" });
  assert.deepEqual(item.secondary, { action: "show", label: "Show page" });
});

test("running, idle and stopping spaces list below, with a quick action instead of push buttons", () => {
  const v = view([space(1, "running", { lastAction: { t: "x", action: "click", label: "คลิก ค้นหา" } }), space(2, "idle"), space(3, "stopped")]);
  assert.deepEqual(v.attention, []);
  const [running, idle, stopping] = v.others;
  assert.equal(running.line, "Claude · คลิก ค้นหา");
  assert.deepEqual(running.quick, { action: "takeover", label: "Take over", kbd: "⌘T" });
  assert.equal(running.primary, null);
  assert.equal(running.age, "1m");
  assert.equal(idle.line, "Claude · idle");
  assert.equal(idle.quick.action, "takeover");
  assert.equal(stopping.line, "Claude · stopping…");
  assert.equal(stopping.busy, true);
  assert.equal(stopping.quick, null);
  assert.equal(stopping.age, null);
  assert.deepEqual(stopping.menu, [], "a stopping space offers nothing more to do");
});

test("a running space without an action yet shows its page title", () => {
  assert.equal(view([space(1, "running")]).others[0].line, "Claude · Page 1");
});

test("the … menu shows the window, opens Baton, and only asks before stopping", () => {
  for (const item of [...view([space(1, "running")]).others, ...view([space(2, "waiting")]).attention]) {
    assert.deepEqual(
      item.menu.map((m) => [m.action, m.label, m.confirm === true]),
      [["show", "Show window", false], ["open", "Open in Baton", false], ["stop", "Stop task…", true]],
    );
  }
});

test("help requests come before take-overs, then running, idle and stopping, each in status order", () => {
  const v = view([space(1, "idle"), space(2, "waiting"), space(3, "running"), space(4, "stopped"), space(5, "waiting", { helpReason: "OTP" }), space(6, "running"), space(7, "waiting", { helpReason: "SSO" })]);
  assert.deepEqual(ids(v.attention), [5, 7, 2]);
  assert.deepEqual(ids(v.others), [3, 6, 1, 4]);
});

test("the header counts what needs you first, then what runs, and says nothing when quiet", () => {
  assert.equal(view([space(1, "waiting"), space(2, "running")]).count, "1 needs you");
  assert.equal(view([space(1, "waiting"), space(2, "waiting", { helpReason: "OTP" }), space(3, "running")]).count, "2 need you");
  assert.equal(view([space(1, "running"), space(2, "running"), space(3, "idle")]).count, "2 running");
  assert.equal(view([space(1, "idle"), space(2, "stopped")]).count, null);
  assert.equal(view([]).count, null);
});

test("empty only without any space", () => {
  assert.equal(view([]).empty, true);
  assert.equal(view([space(1, "idle")]).empty, false);
});

test("the popover shows spaces only; the agent browser is in the window's Settings", () => {
  assert.deepEqual(Object.keys(view([])).sort(), ["attention", "count", "empty", "others"]);
});

test("age reads in minutes, hours and days", () => {
  assert.equal(age(minutesAgo(0.5), NOW), "now");
  assert.equal(age(minutesAgo(7), NOW), "7m");
  assert.equal(age(minutesAgo(125), NOW), "2h 5m");
  assert.equal(age(minutesAgo(120), NOW), "2h");
  assert.equal(age(minutesAgo(3 * 24 * 60 + 5), NOW), "3d");
  assert.equal(age(null, NOW), null);
});

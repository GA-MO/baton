import { test } from "node:test";
import assert from "node:assert/strict";
import { actionArgs, statusView, waitingTransitions } from "../ui/lib/status-view.js";

const space = (id, state, extra = {}) => ({
  id,
  name: `task ${id}`,
  state,
  control: state === "waiting" ? "user" : state === "stopped" ? "stopped" : null,
  leasePid: state === "running" ? 4400 + id : null,
  pages: [{ label: "p1", targetId: `T${id}`, url: `https://example.com/${id}`, title: `Page ${id}` }],
  updatedAt: "2026-10-14T23:40:00.000Z",
  ...extra,
});

const status = (spaces, browser = { state: "running", pid: 1, port: 9333, rssMB: 612.4 }) => ({
  home: "/tmp/h",
  browser,
  spaces,
  imported: null,
});

test("each state gets its pill, hand-off switch and tools", () => {
  const view = statusView(status([space(1, "running"), space(2, "waiting"), space(3, "idle"), space(4, "stopped")]));
  const byId = Object.fromEntries(view.spaces.map((s) => [s.id, s]));
  assert.equal(byId[1].pill, "Running");
  assert.deepEqual(byId[1].handoff, { lit: "Agent driving", action: "takeover", label: "Take over", kbd: "⌘T" });
  assert.deepEqual(byId[1].tools.map((t) => t.label), ["Show", "Stop"]);
  assert.equal(byId[2].pill, "Waiting for you");
  assert.deepEqual(byId[2].handoff, { lit: "You're driving", action: "release", label: "Return to agent" });
  assert.equal(byId[3].handoff.action, "takeover");
  assert.equal(byId[4].handoff, null);
  assert.deepEqual(byId[4].tools, []);
});

test("spaces waiting for you come first, then running, idle and stopping", () => {
  const view = statusView(status([space(1, "idle"), space(2, "running"), space(3, "stopped"), space(4, "waiting"), space(5, "running")]));
  assert.deepEqual(
    view.groups.map((g) => [g.label, g.spaces.map((s) => s.id)]),
    [["Needs you", [4]], ["Running", [2, 5]], ["Idle", [1]], ["Stopping", [3]]],
  );
});

test("an unknown state shows as idle instead of disappearing", () => {
  const view = statusView(status([space(1, "finishing")]));
  assert.deepEqual(view.groups.map((g) => g.label), ["Idle"]);
});

test("running count counts only running spaces, not waiting or idle ones", () => {
  const view = statusView(status([space(1, "running"), space(2, "running"), space(3, "waiting"), space(4, "idle")]));
  assert.equal(view.runningCount, 2);
  assert.equal(view.waitingCount, 1);
});

test("page title falls back to the host, then to a placeholder", () => {
  const view = statusView(
    status([
      space(1, "idle", { pages: [{ label: "p1", url: "https://trello.com/b/x", title: "" }] }),
      space(2, "idle", { pages: [] }),
    ]),
  );
  assert.deepEqual(view.spaces.map((s) => s.title), ["trello.com", "No pages open"]);
});

test("last action reads as the agent's label, falling back to the verb, and stays null when absent", () => {
  const t = "2026-10-15T00:00:00.000Z";
  const [none, labelled, bare] = statusView(
    status([
      space(1, "running", { lastAction: null }),
      space(2, "running", { lastAction: { t, action: "click", label: "คลิก ค้นหา" } }),
      space(3, "running", { lastAction: { t, action: "goto", label: null } }),
    ]),
  ).spaces;
  assert.equal(none.lastAction, null);
  assert.equal(labelled.lastAction, "คลิก ค้นหา");
  assert.equal(bare.lastAction, "goto");
});

test("the help reason shows only while the space waits for you", () => {
  const [waiting, released] = statusView(
    status([space(1, "waiting", { helpReason: "Enter the OTP" }), space(2, "running", { helpReason: "Enter the OTP" })]),
  ).spaces;
  assert.equal(waiting.helpReason, "Enter the OTP");
  assert.equal(released.helpReason, null);
});

test("browser footer shows RAM only while running", () => {
  assert.equal(statusView(status([])).browser.ram, "612 MB");
  const stopped = statusView(status([], { state: "stopped" })).browser;
  assert.equal(stopped.ram, null);
  assert.equal(stopped.label, "Agent browser stopped");
});

test("action buttons map to `baton space <id> <action> --json`", () => {
  assert.deepEqual(actionArgs(7, "release"), ["space", "7", "release", "--json"]);
});

test("the first poll is a baseline and notifies nothing", () => {
  const { entered } = waitingTransitions(null, [space(1, "waiting")]);
  assert.deepEqual(entered, []);
});

test("a space notifies once when it enters waiting, not on every poll while it waits", () => {
  let { states } = waitingTransitions(null, [space(1, "running"), space(2, "idle")]);
  let r = waitingTransitions(states, [space(1, "waiting"), space(2, "idle")]);
  assert.deepEqual(r.entered.map((s) => s.id), [1]);
  r = waitingTransitions(r.states, [space(1, "waiting"), space(2, "idle")]);
  assert.deepEqual(r.entered, []);
  r = waitingTransitions(r.states, [space(1, "running"), space(2, "idle")]);
  r = waitingTransitions(r.states, [space(1, "waiting"), space(2, "idle")]);
  assert.deepEqual(r.entered.map((s) => s.id), [1], "a second hand-off notifies again");
});

test("a new space that appears already waiting notifies", () => {
  const { states } = waitingTransitions(null, [space(1, "running")]);
  const { entered } = waitingTransitions(states, [space(1, "running"), space(9, "waiting")]);
  assert.deepEqual(entered.map((s) => s.id), [9]);
});

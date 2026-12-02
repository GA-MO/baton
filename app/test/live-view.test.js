import { test } from "node:test";
import assert from "node:assert/strict";
import { agentCursor, focusesInput, forwardsInput, IDLE, inHelp, liveReducer, parseFrame, showsStream, streamOn, notesBlocked, toolsFaded } from "../ui/lib/live-view.js";

const run = (...events) => events.reduce(liveReducer, IDLE);
const PAGE = { type: "page", targetId: "T1", label: "p1", url: "https://backoffice.example.com/login", title: "Login", navigated: false };
const streaming = (...more) => run({ type: "connect", spaceId: 7 }, { type: "open" }, PAGE, { type: "state", control: null, helpReason: null, agentAttached: true }, { type: "frame" }, ...more);
const line = (t, extra = {}) => ({ t, page: "p1", action: "click", label: "คลิก เข้าสู่ระบบ", target: "button", outcome: "ok", receipt: null, cursor: { x: 400, y: 300 }, ...extra });
const WIN = { visible: true, section: "spaces", selectedId: 7 };

function frameBuffer(meta, image) {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const buf = new ArrayBuffer(4 + json.length + image.length);
  new DataView(buf).setUint32(0, json.length, true);
  new Uint8Array(buf, 4).set(json);
  new Uint8Array(buf, 4 + json.length).set(image);
  return buf;
}

test("a frame splits into its JSON meta and the image bytes after it", () => {
  const meta = { format: "jpeg", width: 2560, height: 1536, cssWidth: 1280, cssHeight: 768, targetId: "T1", sharp: false, note: "ค้นหา" };
  const f = parseFrame(frameBuffer(meta, new Uint8Array([0xff, 0xd8, 0xff, 0xe0])));
  assert.deepEqual(f.meta, meta);
  assert.deepEqual([...f.image], [0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(parseFrame(new ArrayBuffer(2)), null, "too short for the length");
  const lying = new ArrayBuffer(8);
  new DataView(lying).setUint32(0, 100, true);
  assert.equal(parseFrame(lying), null, "a length past the end");
});

test("the still preview shows until the first frame, and again when the socket is lost", () => {
  const connected = run({ type: "connect", spaceId: 7 }, { type: "open" });
  assert.equal(showsStream(connected), false, "connected without a frame keeps the preview");
  const live = liveReducer(connected, { type: "frame" });
  assert.equal(showsStream(live), true);
  const lost = liveReducer(live, { type: "lost" });
  assert.equal(lost.connection, "failed");
  assert.equal(showsStream(lost), false);
  assert.equal(showsStream(run({ type: "connect", spaceId: 7 }, { type: "lost" })), false, "a live process that never started");
});

test("a frame from a socket that is not open does not switch to the stream", () => {
  assert.equal(showsStream(run({ type: "connect", spaceId: 7 }, { type: "frame" })), false);
  assert.equal(showsStream(run({ type: "frame" })), false);
});

test("input is blocked while the agent drives and forwarded once the user takes over", () => {
  const agent = streaming();
  assert.equal(forwardsInput(agent), false);
  const user = liveReducer(agent, { type: "state", control: "user", helpReason: null, agentAttached: true });
  assert.equal(forwardsInput(user), true);
  assert.equal(forwardsInput(liveReducer(user, { type: "state", control: "stopped", helpReason: null, agentAttached: false })), false);
  assert.equal(forwardsInput(liveReducer(user, { type: "lost" })), false, "nothing to click once the stream is gone");
});

const down = { type: "mouse", event: "mousePressed", x: 10, y: 10, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
const key1 = { type: "key", event: "keyDown", key: "1", code: "Digit1", keyCode: 49, modifiers: 0, text: "1" };
const move = { type: "mouse", event: "mouseMoved", x: 10, y: 10, button: "none", buttons: 0, clickCount: 0, modifiers: 0 };
const wheel = { type: "mouse", event: "mouseWheel", x: 10, y: 10, button: "none", buttons: 0, clickCount: 0, modifiers: 0, deltaX: 0, deltaY: 120 };
const DELIBERATE = { activating: false };
const idleState = { type: "state", control: null, helpReason: null, agentAttached: false };

test("only a state with control user lets input through: using the page while the agent holds it never does", () => {
  const running = streaming();
  const idle = liveReducer(running, idleState);
  for (const [name, s] of [["running", running], ["idle", idle]]) {
    assert.equal(forwardsInput(s), false, name);
    for (const e of [{ type: "claim" }, { type: "claimed", control: "user" }]) {
      assert.equal(forwardsInput(liveReducer(s, e)), false, `${name}: a ${e.type} event from the window takes nothing over`);
    }
  }
  assert.equal(forwardsInput(liveReducer(running, { type: "state", control: "user", helpReason: null, agentAttached: true })), true, "Take over (button or ⌘T)");
  assert.equal(forwardsInput(liveReducer(idle, { type: "state", control: "user", helpReason: null, agentAttached: false })), true, "Take over on an idle space");
});

test("help-request input goes straight to the page, with no note", () => {
  const help = liveReducer(streaming(), { type: "state", control: "user", helpReason: "Enter the code", agentAttached: true });
  assert.equal(forwardsInput(help), true);
  assert.equal(notesBlocked(help, down, DELIBERATE), false);
});

test("a mouse down or a typing key on a page the agent holds gets the note; a move or a scroll does not", () => {
  const running = streaming();
  const idle = liveReducer(running, idleState);
  const stopping = liveReducer(running, { type: "state", control: "stopped", helpReason: null, agentAttached: true });
  for (const [name, s] of [["running", running], ["idle", idle], ["stopping", stopping]]) {
    assert.equal(notesBlocked(s, down, DELIBERATE), true, name);
    assert.equal(notesBlocked(s, key1, DELIBERATE), true, name);
    assert.equal(notesBlocked(s, { type: "text", text: "123" }, DELIBERATE), true, name);
    assert.equal(notesBlocked(s, move, DELIBERATE), false, `${name}: the pointer crossing the page`);
    assert.equal(notesBlocked(s, wheel, DELIBERATE), false, `${name}: scrolling to look`);
  }
});

test("the click that only brings Baton's window forward gets no note", () => {
  assert.equal(notesBlocked(streaming(), down, { activating: true }), false);
});

test("the still preview and a finished space show no note", () => {
  const running = streaming();
  assert.equal(notesBlocked(liveReducer(running, { type: "finished" }), down, DELIBERATE), false, "finished");
  assert.equal(notesBlocked(liveReducer(running, { type: "lost" }), down, DELIBERATE), false, "the still preview after the stream was lost");
  const still = run({ type: "connect", spaceId: 7 }, { type: "open" }, PAGE, { type: "state", control: null, helpReason: null, agentAttached: true });
  assert.equal(notesBlocked(still, down, DELIBERATE), false, "the still preview before the first frame");
});

test("streams only while the window is visible and shows this space", () => {
  const s = streaming();
  assert.equal(streamOn(s, WIN), true);
  assert.equal(streamOn(s, { ...WIN, visible: false }), false, "hidden, minimized or occluded");
  assert.equal(streamOn(s, { ...WIN, section: "sites" }), false, "another section");
  assert.equal(streamOn(s, { ...WIN, selectedId: 8 }), false, "another space");
  assert.equal(streamOn(run({ type: "connect", spaceId: 7 }), WIN), false, "not connected yet");
  assert.equal(streamOn(run({ type: "connect", spaceId: 7 }, { type: "open" }), WIN), true, "connected, waiting for the first frame");
});

test("the agent cursor comes from the newest action with a cursor on the followed page", () => {
  const actions = [line("2026-10-15T07:00:01.000Z", { cursor: { x: 10, y: 20 } }), line("2026-10-15T07:00:02.000Z", { page: "p2", cursor: { x: 900, y: 900 } }), line("2026-10-15T07:00:03.000Z", { cursor: null, action: "wait" })];
  assert.deepEqual(agentCursor(streaming(), actions), { x: 10, y: 20, label: "คลิก เข้าสู่ระบบ" });
  const user = liveReducer(streaming(), { type: "state", control: "user", helpReason: null, agentAttached: true });
  assert.equal(agentCursor(user, actions), null, "the agent does not drive");
});

test("after a navigation the agent cursor hides until a newer action arrives", () => {
  const before = [line("2026-10-15T07:00:01.000Z")];
  const s = streaming({ ...PAGE, url: "https://backoffice.example.com/home", navigated: true, newestAction: before.at(-1).t });
  assert.equal(agentCursor(s, before), null);
  const after = [...before, line("2026-10-15T07:00:05.000Z", { cursor: { x: 50, y: 60 } })];
  assert.deepEqual(agentCursor(s, after), { x: 50, y: 60, label: "คลิก เข้าสู่ระบบ" });
  const notNavigated = streaming({ ...PAGE, title: "Login 2" });
  assert.notEqual(agentCursor(notNavigated, before), null, "a title change keeps the cursor");
});

test("a navigation before any action hides nothing that comes later", () => {
  const s = streaming({ ...PAGE, navigated: true, newestAction: undefined });
  assert.notEqual(agentCursor(s, [line("2026-10-15T07:00:01.000Z")]), null);
});

test("the help state takes keyboard focus once, when it starts", () => {
  const agent = streaming();
  const help = liveReducer(agent, { type: "state", control: "user", helpReason: "Enter the code", agentAttached: true });
  assert.equal(inHelp(help), true);
  assert.equal(focusesInput(agent, help), true);
  assert.equal(focusesInput(help, liveReducer(help, PAGE)), false, "staying in help does not pull focus again");
  const takeover = liveReducer(agent, { type: "state", control: "user", helpReason: null, agentAttached: true });
  assert.equal(focusesInput(agent, takeover), false, "a plain take-over leaves focus where the user put it");
  const helpNoFrame = run({ type: "connect", spaceId: 7 }, { type: "open" }, { type: "state", control: "user", helpReason: "Enter the code", agentAttached: true });
  assert.equal(focusesInput(IDLE, helpNoFrame), false, "nothing to type into before the page shows");
  assert.equal(focusesInput(helpNoFrame, liveReducer(helpNoFrame, { type: "frame" })), true, "focus once the page shows");
});

test("popups close when control leaves the user, and a dialog closes only by its own id", () => {
  const user = liveReducer(streaming(), { type: "state", control: "user", helpReason: null, agentAttached: true });
  const dialog = liveReducer(user, { type: "dialog", id: "d1", dialog: "confirm", message: "Delete?", defaultValue: "" });
  assert.equal(dialog.popup.kind, "dialog");
  assert.equal(liveReducer(dialog, { type: "dialog-closed", id: "d0" }).popup.kind, "dialog");
  assert.equal(liveReducer(dialog, { type: "dialog-closed", id: "d1" }).popup, null);
  const select = liveReducer(user, { type: "select", id: "s1", rect: { x: 1, y: 2, width: 3, height: 4 }, options: [{ label: "Bangkok", disabled: false }], selected: 0 });
  assert.equal(liveReducer(select, { type: "state", control: null, helpReason: null, agentAttached: true }).popup, null);
  assert.equal(liveReducer(select, { ...PAGE, navigated: true }).popup, null, "a navigation closes a select");
});

test("the tools fade after the pointer rests, but not in help, over a popup or under the pointer", () => {
  const s = streaming();
  assert.equal(toolsFaded(s, { idleMs: 2500, onTools: false }), true);
  assert.equal(toolsFaded(s, { idleMs: 500, onTools: false }), false);
  assert.equal(toolsFaded(s, { idleMs: 2500, onTools: true }), false);
  const help = liveReducer(s, { type: "state", control: "user", helpReason: "OTP", agentAttached: true });
  assert.equal(toolsFaded(help, { idleMs: 9000, onTools: false }), false);
  assert.equal(toolsFaded(run({ type: "connect", spaceId: 7 }), { idleMs: 9000, onTools: false }), false, "over the still preview");
});

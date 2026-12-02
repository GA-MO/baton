import { test } from "node:test";
import assert from "node:assert/strict";
import { usesPage, composeMessage, modifiers, mouseMessage, routeKey, shortcutCombo, SHORTCUTS, textMessage } from "../ui/lib/live-input.js";

const key = (k, extra = {}) => ({
  type: "keydown",
  key: k,
  code: "",
  keyCode: 0,
  repeat: false,
  location: 0,
  isComposing: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
});
const AREA = { left: 236, top: 46, height: 700 };
const mouse = (type, extra = {}) => ({
  type,
  clientX: 300,
  clientY: 100,
  button: 0,
  buttons: 0,
  detail: 1,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
});

test("modifiers use CDP's bits: Alt 1, Ctrl 2, Meta 4, Shift 8", () => {
  assert.equal(modifiers({ altKey: true, ctrlKey: false, metaKey: true, shiftKey: true }), 13);
  assert.equal(modifiers({ altKey: false, ctrlKey: true, metaKey: false, shiftKey: false }), 2);
});

test("mouse positions are relative to the live area, with the pressed button and click count", () => {
  assert.deepEqual(mouseMessage(mouse("mousedown", { detail: 2, buttons: 1, shiftKey: true }), AREA), {
    type: "mouse",
    event: "mousePressed",
    x: 64,
    y: 54,
    button: "left",
    buttons: 1,
    clickCount: 2,
    modifiers: 8,
  });
  assert.equal(mouseMessage(mouse("mousedown", { button: 2, buttons: 2 }), AREA).button, "right");
  const drag = mouseMessage(mouse("mousemove", { buttons: 1, button: 0 }), AREA);
  assert.equal(drag.event, "mouseMoved");
  assert.equal(drag.button, "left", "a move with the left button held drags");
  assert.equal(mouseMessage(mouse("mousemove"), AREA).button, "none");
});

test("wheel deltas arrive in CSS px whatever unit the event used", () => {
  const px = mouseMessage(mouse("wheel", { deltaX: 0, deltaY: 120, deltaMode: 0 }), AREA);
  assert.deepEqual([px.event, px.deltaX, px.deltaY], ["mouseWheel", 0, 120]);
  assert.equal(mouseMessage(mouse("wheel", { deltaX: 0, deltaY: 3, deltaMode: 1 }), AREA).deltaY, 48);
  assert.equal(mouseMessage(mouse("wheel", { deltaX: 0, deltaY: 1, deltaMode: 2 }), AREA).deltaY, 700);
});

test("a Thai key types its character as keyDown with text", () => {
  const r = routeKey(key("ส", { code: "KeyL", keyCode: 76 }));
  assert.equal(r.kind, "page");
  assert.deepEqual(r.msg, { type: "key", event: "keyDown", key: "ส", code: "KeyL", keyCode: 76, modifiers: 0, autoRepeat: false, location: 0, text: "ส" });
});

test("Enter types a carriage return", () => {
  const r = routeKey(key("Enter", { code: "Enter", keyCode: 13 }));
  assert.equal(r.msg.event, "keyDown");
  assert.equal(r.msg.text, "\r");
});

test("editing keys name their macOS command, since synthetic keys do not run the key bindings", () => {
  const back = routeKey(key("Backspace", { code: "Backspace", keyCode: 8 }));
  assert.equal(back.msg.event, "rawKeyDown");
  assert.deepEqual(back.msg.commands, ["deleteBackward"]);
  assert.equal(back.msg.text, undefined);
  assert.deepEqual(routeKey(key("a", { metaKey: true })).msg.commands, ["selectAll"]);
  assert.deepEqual(routeKey(key("Z", { metaKey: true, shiftKey: true })).msg.commands, ["redo"]);
  assert.deepEqual(routeKey(key("ArrowLeft", { altKey: true, shiftKey: true })).msg.commands, ["moveWordLeftAndModifySelection"]);
  const tab = routeKey(key("Tab", { keyCode: 9 }));
  assert.equal(tab.msg.event, "rawKeyDown");
  assert.equal(tab.msg.commands, undefined, "a key without a command goes as is");
});

test("a ⌘ letter is a combination, not typed text", () => {
  const r = routeKey(key("c", { metaKey: true }));
  assert.equal(r.msg.event, "rawKeyDown");
  assert.equal(r.msg.text, undefined);
  assert.equal(r.msg.modifiers, 4);
});

test("key releases forward as keyUp", () => {
  const r = routeKey(key("ส", { type: "keyup" }));
  assert.equal(r.msg.event, "keyUp");
  assert.equal(r.msg.text, undefined);
});

test("Baton's shortcuts never reach the page, even while the user drives", () => {
  assert.deepEqual(routeKey(key("t", { metaKey: true })), { kind: "shortcut", name: "handoff" });
  assert.deepEqual(routeKey(key(".", { metaKey: true })), { kind: "shortcut", name: "stop" });
  assert.deepEqual(routeKey(key("S", { metaKey: true, shiftKey: true })), { kind: "shortcut", name: "show" });
  assert.deepEqual(routeKey(key("s", { metaKey: true, ctrlKey: true })), { kind: "shortcut", name: "sidebar" });
  assert.deepEqual(routeKey(key("A", { metaKey: true, shiftKey: true })), { kind: "shortcut", name: "timeline" });
  assert.deepEqual(routeKey(key(",", { metaKey: true })), { kind: "shortcut", name: "settings" }, "⌘, opens Settings, as in any Mac app");
  for (const k of ["w", "q"]) assert.equal(routeKey(key(k, { metaKey: true })).kind, "shortcut");
  assert.equal(SHORTCUTS[shortcutCombo(key("s", { metaKey: true }))], undefined, "plain ⌘S is the page's");
});

test("⌘V is left to the paste event, which sends the clipboard as text", () => {
  assert.deepEqual(routeKey(key("v", { metaKey: true })), { kind: "native" });
  assert.deepEqual(textMessage("สมชาย 123"), { type: "text", text: "สมชาย 123" });
});

test("keys an IME is composing are left to the IME", () => {
  assert.deepEqual(routeKey(key("a", { isComposing: true })), { kind: "native" });
  assert.deepEqual(routeKey(key("a", { keyCode: 229 })), { kind: "native" });
  assert.deepEqual(routeKey(key("Dead")), { kind: "native" });
  assert.deepEqual(composeMessage("ภาษา"), { type: "compose", text: "ภาษา", selectionStart: 4, selectionEnd: 4 });
});

test("a button going down, a typing or editing key, and pasted or composed text use the page", () => {
  assert.equal(usesPage(mouseMessage(mouse("mousedown", { buttons: 1 }), AREA)), true);
  assert.equal(usesPage(mouseMessage(mouse("mousedown", { button: 2, buttons: 2 }), AREA)), true, "a right click opens the page's menu");
  assert.equal(usesPage(routeKey(key("ส")).msg), true);
  assert.equal(usesPage(routeKey(key("Backspace", { keyCode: 8 })).msg), true);
  assert.equal(usesPage(routeKey(key("Enter", { keyCode: 13 })).msg), true);
  assert.equal(usesPage(routeKey(key("a", { metaKey: true })).msg), true, "⌘A selects in the page");
  assert.equal(usesPage(textMessage("123456")), true);
  assert.equal(usesPage(composeMessage("ภา")), true);
});

test("the pointer crossing the page, a release, a key going up, a scroll, Tab, Escape and lone modifiers do not", () => {
  assert.equal(usesPage(mouseMessage(mouse("mousemove"), AREA)), false);
  assert.equal(usesPage(mouseMessage(mouse("mousemove", { buttons: 1 }), AREA)), false);
  assert.equal(usesPage(mouseMessage(mouse("mouseup"), AREA)), false);
  assert.equal(usesPage(mouseMessage(mouse("wheel", { deltaX: 0, deltaY: 120, deltaMode: 0 }), AREA)), false);
  assert.equal(usesPage(routeKey(key("ส", { type: "keyup" })).msg), false);
  for (const k of ["Tab", "Escape", "Shift", "Meta", "Alt", "Control", "CapsLock"]) assert.equal(usesPage(routeKey(key(k)).msg), false, k);
});

test("Baton's shortcuts are the window's, never the page's", () => {
  assert.equal(routeKey(key("t", { metaKey: true })).kind, "shortcut");
});

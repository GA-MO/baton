// Pure mapping from DOM input events to the live view's client messages
// (docs/design/app-contract.md, "Phase 3: full-bleed live window"). The
// window passes plain event-shaped objects, so node:test can drive it.

/** CDP's modifier bits. */
export function modifiers(e) {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

const BUTTONS = ["left", "middle", "right", "back", "forward"];

/** The button a move drags with, from the DOM's `buttons` bit field (left 1, right 2, middle 4). */
function heldButton(buttons) {
  if (buttons & 1) return "left";
  if (buttons & 4) return "middle";
  if (buttons & 2) return "right";
  return "none";
}

/** A wheel delta in CSS px, whatever unit the event reports it in. */
function wheelPx(delta, mode, pageHeight) {
  if (mode === 1) return delta * 16;
  if (mode === 2) return delta * pageHeight;
  return delta;
}

const MOUSE_EVENTS = { mousemove: "mouseMoved", mousedown: "mousePressed", mouseup: "mouseReleased", wheel: "mouseWheel" };

/**
 * A `mouse` message for a DOM mouse or wheel event. `area` is the live area's box in client
 * coordinates; the page's CSS px map 1:1 onto it.
 * @param {{ type: string, clientX: number, clientY: number, button: number, buttons: number, detail: number,
 *   altKey: boolean, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean, deltaX?: number, deltaY?: number, deltaMode?: number }} e
 * @param {{ left: number, top: number, height: number }} area
 */
export function mouseMessage(e, area) {
  const event = MOUSE_EVENTS[e.type];
  const msg = {
    type: "mouse",
    event,
    x: Math.round(e.clientX - area.left),
    y: Math.round(e.clientY - area.top),
    button: event === "mouseMoved" || event === "mouseWheel" ? heldButton(e.buttons) : (BUTTONS[e.button] ?? "none"),
    buttons: e.buttons,
    clickCount: event === "mousePressed" || event === "mouseReleased" ? Math.max(1, e.detail) : 0,
    modifiers: modifiers(e),
  };
  if (event === "mouseWheel") {
    msg.deltaX = wheelPx(e.deltaX, e.deltaMode, area.height);
    msg.deltaY = wheelPx(e.deltaY, e.deltaMode, area.height);
  }
  return msg;
}

/**
 * macOS editing commands by key combination. Chrome on a Mac runs its native key bindings only for
 * real key presses, so a synthetic Backspace or ⌘A edits nothing unless it names the command
 * (measured in the prototype).
 */
export const MAC_COMMANDS = {
  "Meta+a": "selectAll",
  "Meta+c": "copy",
  "Meta+x": "cut",
  "Meta+z": "undo",
  "Meta+Shift+z": "redo",
  Backspace: "deleteBackward",
  Delete: "deleteForward",
  "Alt+Backspace": "deleteWordBackward",
  "Alt+Delete": "deleteWordForward",
  "Meta+Backspace": "deleteToBeginningOfLine",
  ArrowLeft: "moveLeft",
  ArrowRight: "moveRight",
  ArrowUp: "moveUp",
  ArrowDown: "moveDown",
  "Shift+ArrowLeft": "moveLeftAndModifySelection",
  "Shift+ArrowRight": "moveRightAndModifySelection",
  "Shift+ArrowUp": "moveUpAndModifySelection",
  "Shift+ArrowDown": "moveDownAndModifySelection",
  "Alt+ArrowLeft": "moveWordLeft",
  "Alt+ArrowRight": "moveWordRight",
  "Alt+Shift+ArrowLeft": "moveWordLeftAndModifySelection",
  "Alt+Shift+ArrowRight": "moveWordRightAndModifySelection",
  "Meta+ArrowLeft": "moveToLeftEndOfLine",
  "Meta+ArrowRight": "moveToRightEndOfLine",
  "Meta+ArrowUp": "moveToBeginningOfDocument",
  "Meta+ArrowDown": "moveToEndOfDocument",
  "Meta+Shift+ArrowLeft": "moveToLeftEndOfLineAndModifySelection",
  "Meta+Shift+ArrowRight": "moveToRightEndOfLineAndModifySelection",
  "Meta+Shift+ArrowUp": "moveToBeginningOfDocumentAndModifySelection",
  "Meta+Shift+ArrowDown": "moveToEndOfDocumentAndModifySelection",
};

const commandCombo = (e) =>
  [e.metaKey && "Meta", e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.key.length === 1 ? e.key.toLowerCase() : e.key].filter(Boolean).join("+");

/**
 * Baton's own shortcuts by combination, as `shortcutCombo` spells them. They act on Baton and never
 * reach the page, even while the user drives.
 */
export const SHORTCUTS = {
  "meta+t": "handoff",
  "meta+.": "stop",
  "meta+shift+s": "show",
  "meta+shift+a": "timeline",
  "ctrl+meta+s": "sidebar",
  "meta+w": "close",
  "meta+q": "quit",
  "meta+1": "section-1",
  "meta+2": "section-2",
  "meta+3": "section-3",
  "meta+4": "section-4",
  "meta+,": "settings",
};

/** "meta+t", "ctrl+meta+s", "meta+shift+s"; keys without ⌘ keep their own name ("ArrowUp"). */
export function shortcutCombo(e) {
  const ctrl = e.ctrlKey && e.metaKey ? "ctrl+" : "";
  const meta = e.metaKey ? "meta+" : "";
  const shift = e.shiftKey && e.metaKey ? "shift+" : "";
  return `${ctrl}${meta}${shift}${e.metaKey ? e.key.toLowerCase() : e.key}`;
}

/** One character the key types, as opposed to a named key ("Enter", "Dead") or a ⌘/⌃ combination. */
function typesText(e) {
  return [...e.key].length === 1 && !e.metaKey && !e.ctrlKey;
}

/**
 * What a key event in the live view's input element does.
 * - `shortcut`: one of Baton's own; the window runs it.
 * - `native`: leave it to WebKit: an IME composing, a dead key, or ⌘V, whose paste event carries the
 *   clipboard text.
 * - `page`: `msg` for the page; whether it goes out is the window's call.
 * @param {{ type: "keydown" | "keyup", key: string, code: string, keyCode: number, repeat: boolean, location: number,
 *   isComposing: boolean, altKey: boolean, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean }} e
 */
export function routeKey(e) {
  const name = SHORTCUTS[shortcutCombo(e)];
  if (name) return { kind: "shortcut", name };
  if (e.isComposing || e.keyCode === 229 || e.key === "Dead" || e.key === "Process") return { kind: "native" };
  if (e.metaKey && e.key.toLowerCase() === "v") return { kind: "native" };
  const base = { type: "key", key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiers(e), autoRepeat: e.repeat, location: e.location };
  if (e.type === "keyup") return { kind: "page", msg: { ...base, event: "keyUp" } };
  if (typesText(e)) return { kind: "page", msg: { ...base, event: "keyDown", text: e.key } };
  if (e.key === "Enter") return { kind: "page", msg: { ...base, event: "keyDown", text: "\r" } };
  const command = MAC_COMMANDS[commandCombo(e)];
  return { kind: "page", msg: { ...base, event: "rawKeyDown", ...(command ? { commands: [command] } : {}) } };
}

/** Pasted or IME-committed text, typed into the page as is. */
export function textMessage(text) {
  return { type: "text", text };
}

/** An IME's marked text, shown in the page as the user composes; the caret sits at its end. */
export function composeMessage(text) {
  return { type: "compose", text, selectionStart: text.length, selectionEnd: text.length };
}

/**
 * Keys that do not use the page: modifiers on their own, and Tab and Escape, which move through or
 * leave Baton's own controls while the agent drives.
 */
const NOT_USE = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "FnLock", "Tab", "Escape"]);

/**
 * Whether a message is the user deliberately using the page: a mouse button going down, a key that
 * types or edits, pasted or composed text. A move, a release, a key going up and the wheel are not:
 * the pointer crossing the page or a scroll to look around says nothing while the agent drives.
 * @param {{ type: string, event?: string, key?: string }} msg
 */
export function usesPage(msg) {
  if (msg.type === "mouse") return msg.event === "mousePressed";
  if (msg.type === "key") return (msg.event === "keyDown" || msg.event === "rawKeyDown") && !NOT_USE.has(msg.key);
  return msg.type === "text" || msg.type === "compose";
}

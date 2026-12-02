// The main window's live view of one space as data: a reducer over the
// connection's lifecycle and the live process's messages, plus the pure
// questions the window asks of it (show the stream or the still preview,
// forward input, stream or not, where the agent cursor is).
// Protocol: docs/design/app-contract.md, "Phase 3: full-bleed live window".

import { usesPage } from "./live-input.js";
import { cursorIsCurrent } from "./window-view.js";

/**
 * - `idle`: no live process for this window, or its space finished.
 * - `connecting`: `baton space <id> live` is starting or the socket is opening.
 * - `open`: connected, no frame drawn yet; the still preview shows.
 * - `streaming`: at least one frame drawn; the canvas shows.
 * - `failed`: the process could not start or the socket closed; the still preview shows.
 * @typedef {"idle" | "connecting" | "open" | "streaming" | "failed"} Connection
 */

/**
 * Baton-drawn stand-ins for Chrome's own popups, at most one at a time.
 * @typedef {{ kind: "select", id: string, rect: Rect, options: { label: string, disabled: boolean }[], selected: number }
 *   | { kind: "contextmenu", x: number, y: number, link: string | null, selection: string }
 *   | { kind: "dialog", id: string, dialog: "alert" | "confirm" | "prompt", message: string, defaultValue: string }} Popup
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 */

/**
 * @typedef {{
 *   spaceId: number | null,
 *   connection: Connection,
 *   control: "user" | "stopped" | null,
 *   helpReason: string | null,
 *   agentAttached: boolean,
 *   page: { targetId: string, label: string, url: string, title: string } | null,
 *   cursorAfter: string | null,
 *   popup: Popup | null,
 * }} Live
 * `cursorAfter` is set when the followed page navigates: the time of the newest action then known.
 * The agent cursor stays hidden until an action newer than that arrives.
 */

/** @type {Live} */
export const IDLE = {
  spaceId: null,
  connection: "idle",
  control: null,
  helpReason: null,
  agentAttached: false,
  page: null,
  cursorAfter: null,
  popup: null,
};

const CONNECTED = new Set(["open", "streaming"]);

/**
 * Window events: `connect` (spaceId), `open`, `frame`, `lost`, `disconnect`, `dismiss` (the user closed
 * a popup), and the live process's JSON messages by their own `type`. Only a `state` with control `user`,
 * after the hand-off switch or a help request, lets input through. A `page` message carries
 * `newestAction`, the `t` of the newest timeline line the window knows.
 * @param {Live} s
 * @returns {Live}
 */
export function liveReducer(s, e) {
  switch (e.type) {
    case "connect":
      return { ...IDLE, spaceId: e.spaceId, connection: "connecting" };
    case "disconnect":
      return IDLE;
    case "open":
      return s.connection === "connecting" ? { ...s, connection: "open" } : s;
    case "frame":
      // Unchanged after the first frame, so the window re-renders once, not on every frame.
      return s.connection === "open" ? { ...s, connection: "streaming" } : s;
    case "lost":
      return s.connection === "idle" ? s : { ...s, connection: "failed", popup: null };
    case "finished":
      return { ...s, connection: "idle", popup: null };
    case "state":
      return {
        ...s,
        control: e.control ?? null,
        helpReason: e.helpReason ?? null,
        agentAttached: Boolean(e.agentAttached),
        popup: e.control === "user" ? s.popup : null,
      };
    case "page": {
      const page = { targetId: e.targetId, label: e.label, url: e.url, title: e.title };
      if (!e.navigated) return { ...s, page };
      const popup = s.popup?.kind === "dialog" ? s.popup : null;
      return { ...s, page, cursorAfter: e.newestAction ?? "", popup };
    }
    case "select":
      return { ...s, popup: { kind: "select", id: e.id, rect: e.rect, options: e.options, selected: e.selected } };
    case "contextmenu":
      return { ...s, popup: { kind: "contextmenu", x: e.x, y: e.y, link: e.link ?? null, selection: e.selection ?? "" } };
    case "dialog":
      return { ...s, popup: { kind: "dialog", id: e.id, dialog: e.dialog, message: e.message ?? "", defaultValue: e.defaultValue ?? "" } };
    case "dialog-closed":
      return s.popup?.kind === "dialog" && s.popup.id === e.id ? { ...s, popup: null } : s;
    case "dismiss":
      return { ...s, popup: null };
    default:
      return s;
  }
}

/** Frames are flowing, so the canvas shows instead of the still preview from `watch`. */
export const showsStream = (s) => s.connection === "streaming";

/** Input reaches the page only while the user drives and the user can see the page. */
export const forwardsInput = (s) => showsStream(s) && s.control === "user";

/**
 * Whether input that does not reach the page gets a note pointing at Take over: deliberate use of the
 * live page while the agent holds it, the space is idle or it is stopping. Using the page never takes it
 * over; only the hand-off switch does, since an accidental click while watching would pause the agent.
 * Not over the still preview, and not the click that only brought Baton's window forward (`activating`).
 * @param {{ type: string, event?: string, key?: string }} msg @param {{ activating: boolean }} how
 */
export function notesBlocked(s, msg, how) {
  return showsStream(s) && !forwardsInput(s) && !how.activating && usesPage(msg);
}

/** The agent asked for help: the user drives, with a reason to show. */
export const inHelp = (s) => s.control === "user" && s.helpReason != null;

/**
 * Whether the live process should stream: connected, and the window shows this very space.
 * @param {{ visible: boolean, section: string, selectedId: number | null }} win
 */
export function streamOn(s, win) {
  return CONNECTED.has(s.connection) && win.visible && win.section === "spaces" && win.selectedId === s.spaceId;
}

/**
 * Keyboard focus goes to the live input when the agent asks for help, so the user can type the
 * code at once. Only on entering that state, so it does not pull focus back from Baton's own buttons.
 */
export function focusesInput(prev, next) {
  const ready = (s) => inHelp(s) && forwardsInput(s);
  return ready(next) && !ready(prev);
}

/**
 * The agent cursor over the live view, from the newest timeline line on the followed page that has a
 * cursor. Its CSS px are the live view's, since the page's viewport matches it. None while the user
 * drives, after a navigation until a newer action, or once the page left the URL the action ran on.
 * @param {Live} s
 * @param {{ t: string, page: string, label: string | null, cursor: { x: number, y: number } | null, receipt: object | null }[]} actions
 * @returns {{ x: number, y: number, label: string | null } | null}
 */
export function agentCursor(s, actions) {
  if (!showsStream(s) || s.control === "user" || !s.page) return null;
  const line = actions.findLast((l) => l.page === s.page.label && l.cursor);
  if (!line) return null;
  if (s.cursorAfter != null && !(line.t > s.cursorAfter)) return null;
  const spot = { x: line.cursor.x, y: line.cursor.y, label: line.label ?? null };
  return cursorIsCurrent(actions, { cursor: spot, label: s.page.label, url: s.page.url }) ? spot : null;
}

export const FADE_MS = 2000;

/**
 * The floating tools fade after the pointer rests, so they cover less of the page. They stay while
 * the agent asks for help, while a popup is open, while the pointer or focus is on them, and over
 * the still preview, which they do not hide anything of.
 * @param {{ idleMs: number, onTools: boolean }} pointer
 */
export function toolsFaded(s, pointer) {
  return showsStream(s) && !inHelp(s) && !s.popup && !pointer.onTools && pointer.idleMs >= FADE_MS;
}

/**
 * A binary frame: a 4-byte little-endian length n, n bytes of UTF-8 JSON, then the image.
 * @param {ArrayBuffer} buffer
 * @returns {{ meta: { format: string, width: number, height: number, cssWidth: number, cssHeight: number, targetId: string, sharp: boolean }, image: Uint8Array } | null}
 */
export function parseFrame(buffer) {
  if (buffer.byteLength < 4) return null;
  const n = new DataView(buffer).getUint32(0, true);
  if (4 + n > buffer.byteLength) return null;
  try {
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
    return { meta, image: new Uint8Array(buffer, 4 + n) };
  } catch {
    return null;
  }
}

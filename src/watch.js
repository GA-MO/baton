// @ts-check
// `baton space <id> watch --json` prints one JSON object per line:
//   { "type": "state", "space": <the space as status --json lists it> }   at start and on any change
//   { "type": "actions", "actions": [<timeline lines>], "reset": bool }   new lines; reset replaces the list
//   { "type": "preview", "preview": <space preview --json> }              at most every 2 s, on a change,
//                                                                        with the in-page overlay as the window shows it
//   { "type": "preview-error", "error": { code, message } }               when the preview fails, once per code
//   { "type": "finished" }                                               then it exits 0
// It ends when the space finishes or stdin closes. It only reads, as `actions` and `preview` do.

import { readActions } from "./actions.js";
import { pageTargets } from "./browser.js";
import { asBatonError } from "./errors.js";
import { spacePreview } from "./space.js";
import { spaceStatus } from "./status.js";
import { loadSpace } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {{ type: string, [key: string]: unknown }} WatchEvent */

export const WATCH_MS = { state: 1000, preview: 2000 };

/**
 * @param {Paths} p @param {number} port @param {number} id @param {number} width
 * @param {{ emit: (e: WatchEvent) => void, stopped: Promise<void> }} io `stopped` resolves when the
 * reader goes away (stdin closed)
 */
export async function watchSpace(p, port, id, width, io) {
  let done = false;
  io.stopped.then(() => (done = true));
  /** @type {string | undefined} */
  let lastState;
  /** @type {string[]} */
  let shown = [];
  /** @type {string | undefined} */
  let lastPreview;
  /** @type {string | undefined} */
  let lastError;
  let nextPreview = 0;

  /** @returns {Promise<boolean>} false once the space is gone */
  const followSpace = async () => {
    const loaded = loadSpace(p, id);
    if (loaded.state !== "live") return false;
    const space = spaceStatus(p, loaded.record, await pageTargets(port));
    // The timeline already reports every action, so a new last action alone is not a change of state.
    const { lastAction: _a, updatedAt: _u, ...rest } = space;
    const state = JSON.stringify(rest);
    if (state !== lastState) io.emit({ type: "state", space });
    lastState = state;
    const lines = readActions(p, id).map((l) => JSON.stringify(l));
    const fresh = newLines(shown, lines);
    if (fresh.lines.length > 0 || fresh.reset) io.emit({ type: "actions", actions: fresh.lines.map((l) => JSON.parse(l)), reset: fresh.reset });
    shown = lines;
    return true;
  };

  const followPreview = async () => {
    try {
      const shot = await spacePreview(p, port, id, width, { withOverlay: true });
      const key = JSON.stringify([shot.targetId, shot.image, shot.cursor, shot.url, shot.title]);
      if (key !== lastPreview) io.emit({ type: "preview", preview: shot });
      lastPreview = key;
      lastError = undefined;
    } catch (e) {
      const { code, message } = asBatonError(e);
      if (code === "not-found" && loadSpace(p, id).state !== "live") return;
      if (code !== lastError) io.emit({ type: "preview-error", error: { code, message } });
      lastError = code;
      lastPreview = undefined;
    }
  };

  while (!done) {
    if (!(await followSpace())) {
      io.emit({ type: "finished" });
      return;
    }
    if (Date.now() >= nextPreview) {
      nextPreview = Date.now() + WATCH_MS.preview;
      await followPreview();
    }
    await Promise.race([io.stopped, new Promise((r) => setTimeout(r, WATCH_MS.state))]);
  }
}

/**
 * The lines of `now` that follow the ones already sent. The file only grows at its end and drops its
 * oldest lines at 200, so the newest line sent is found again unless the file was replaced, which resets.
 * @param {string[]} sent @param {string[]} now @returns {{ lines: string[], reset: boolean }}
 */
export function newLines(sent, now) {
  if (sent.length === 0) return { lines: now, reset: false };
  const last = sent.at(-1);
  const at = now.lastIndexOf(/** @type {string} */ (last));
  return at === -1 ? { lines: now, reset: true } : { lines: now.slice(at + 1), reset: false };
}

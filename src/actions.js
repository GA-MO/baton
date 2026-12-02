// @ts-check
// A task space's live timeline: `spaces/<id>.actions.jsonl`, one JSON line per page-driving call, for
// the app to show while the space runs. Only the lease holder appends. A line holds metadata only:
// never typed text, file contents, cookie or authorization values, or page text. The file is deleted
// when the space finishes or is stopped, so nothing accumulates.

import fs from "node:fs";
import path from "node:path";

export const MAX_ACTIONS = 200;

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {{ x: number, y: number }} Point */
/** @typedef {{ url?: { from: string, to: string }, title?: { from: string, to: string }, dialogs?: { from: number, to: number }, popups?: string[] }} LoggedReceipt */
/**
 * `t` is when the call started. `outcome` is "ok" or the error's code. `cursor` is the viewport point
 * (CSS pixels) a pointer action aimed at.
 * @typedef {{ t: string, page: string, action: string, label: string | null, target: string | null, outcome: string, receipt: LoggedReceipt | null, cursor: Point | null }} ActionLine
 */

const actionsFile = (/** @type {Paths} */ p, /** @type {number} */ id) => path.join(p.spaces, `${id}.actions.jsonl`);

/**
 * Rewrites the whole file through tmp + rename(2), so a reader never sees a half line and the cap holds
 * without a second pass. At 200 short lines the rewrite costs well under a millisecond.
 * @param {Paths} p @param {number} id @param {ActionLine} line
 */
export function appendAction(p, id, line) {
  const file = actionsFile(p, id);
  const lines = [...readLines(file), JSON.stringify(line)].slice(-MAX_ACTIONS);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${lines.join("\n")}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Lines newer than `since` (an ISO time), oldest first. @param {Paths} p @param {number} id @param {string} [since] @returns {ActionLine[]} */
export function readActions(p, id, since) {
  /** @type {ActionLine[]} */
  const out = [];
  for (const text of readLines(actionsFile(p, id))) {
    try {
      const line = JSON.parse(text);
      if (since === undefined || line.t > since) out.push(line);
    } catch {}
  }
  return out;
}

/** @param {Paths} p @param {number} id */
export function lastAction(p, id) {
  const line = readActions(p, id).at(-1);
  return line ? { t: line.t, action: line.action, label: line.label } : null;
}

/** @param {Paths} p @param {number} id */
export function removeActions(p, id) {
  fs.rmSync(actionsFile(p, id), { force: true });
}

/** @param {string} file @returns {string[]} */
function readLines(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw e;
  }
}

/**
 * A URL without its query, fragment and user info, which can carry tokens, one-time codes and passwords.
 * @param {string} url
 */
export function safeUrl(url) {
  try {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    u.username = "";
    u.password = "";
    return u.href;
  } catch {
    return "(not a URL)";
  }
}

/**
 * The key for the timeline. A single character is left out, because pressing keys one by one types text.
 * @param {string} key
 */
export function keyName(key) {
  return [...key].length > 1 ? key : "key";
}

/** What an action changed, minus anything that can carry a secret or page text (a JS dialog's message). @param {import("./runtime.js").Receipt} r @returns {LoggedReceipt} */
export function loggedReceipt(r) {
  /** @type {LoggedReceipt} */
  const out = {};
  if (r.url) out.url = { from: safeUrl(r.url.from), to: safeUrl(r.url.to) };
  if (r.title) out.title = r.title;
  if (r.dialogs) out.dialogs = r.dialogs;
  if (r.popups.length) out.popups = r.popups.map((pp) => pp.label);
  return out;
}

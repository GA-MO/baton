// @ts-check

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readActions, MAX_ACTIONS } from "./actions.js";
import { VERSION } from "./install.js";
import { controlWrittenAt, isAlive, leaseHolder, listSpaces, readControl } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./overlay-page.js").OverlayView} OverlayView */
/** @typedef {import("./overlay-page.js").OverlayMessage} OverlayMessage */

export const LISTENER_ENTRY = fileURLToPath(new URL("./overlay-listener.js", import.meta.url));

/** @typedef {{ cursor: boolean }} OverlaySettings */

/** @param {Paths} p @returns {OverlaySettings} */
export function readOverlaySettings(p) {
  try {
    const cursor = JSON.parse(fs.readFileSync(p.overlay, "utf8"))?.cursor;
    return { cursor: cursor === true };
  } catch {
    return { cursor: false };
  }
}

/** @param {Paths} p @param {OverlaySettings} settings */
export function writeOverlaySettings(p, settings) {
  const tmp = `${p.overlay}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings), { mode: 0o600 });
  fs.renameSync(tmp, p.overlay);
}

/**
 * A next step is shown only if the run recorded it after the user's latest take-over: one left from an
 * earlier take-over describes a step the agent may have taken since.
 * @param {Paths} p @param {import("./store.js").SpaceRecord} record @param {import("./store.js").PageRecord} page @param {OverlaySettings} settings
 * @returns {OverlayView}
 */
export function overlayView(p, record, page, settings) {
  const control = readControl(p, record.id);
  const cursor = settings.cursor;
  if (control === null) return { mode: "agent", cursor, running: leaseHolder(p, record.id) !== undefined };
  if (control === "stopped") return { mode: "stopped", cursor, closes: page.origin !== "adopted" };
  const since = controlWrittenAt(p, record.id);
  const next = record.nextStep && since !== undefined && Date.parse(record.nextStep.at) >= since ? record.nextStep : undefined;
  const count = next ? readActions(p, record.id).length : 0;
  return {
    mode: "user",
    cursor,
    reason: record.helpReason ?? null,
    next: next ? { text: next.text, step: count < MAX_ACTIONS ? count + 1 : null } : null,
  };
}

/** @param {Paths} p @param {OverlaySettings} settings @returns {Map<string, { spaceId: number, view: OverlayView }>} */
export function overlayPages(p, settings) {
  /** @type {Map<string, { spaceId: number, view: OverlayView }>} */
  const out = new Map();
  for (const record of listSpaces(p)) {
    if (record.kept) continue;
    for (const page of record.pages) out.set(page.targetId, { spaceId: record.id, view: overlayView(p, record, page, settings) });
  }
  return out;
}

/** @param {string} payload @returns {OverlayMessage | undefined} */
export function parseOverlayMessage(payload) {
  try {
    const m = JSON.parse(payload);
    if (m?.type === "ready") return { type: "ready" };
    if (m?.type === "action" && ["takeover", "release", "stop"].includes(m.action)) return { type: "action", action: m.action };
  } catch {}
  return undefined;
}

/**
 * Like redirect.json, overlay-listener.json is a shortcut: the listener's own lock decides, so two runs
 * that start one each leave one running.
 * @param {Paths} p @param {number} chromePid @param {number} port
 */
export function startOverlayListener(p, chromePid, port) {
  try {
    const known = JSON.parse(fs.readFileSync(p.overlayListener, "utf8"));
    if (known.chrome === chromePid && known.version === VERSION && Number.isInteger(known.pid) && isAlive(known.pid)) return;
    // A listener of another version (baton was updated while Chrome ran) gives way to this one. It runs
    // from its own version's folder, which it wrote down; the pid is checked against that first, since by
    // now it may be another program's.
    if (known.version !== VERSION && Number.isInteger(known.pid) && typeof known.entry === "string" && isListener(known.pid, known.entry, p.home)) process.kill(known.pid, "SIGTERM");
  } catch {}
  const child = spawn(process.execPath, [LISTENER_ENTRY, p.home, String(port), String(chromePid)], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

/** @param {number} pid @param {string} entry @param {string} home */
function isListener(pid, entry, home) {
  try {
    const command = execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    return command.includes(entry) && command.includes(home);
  } catch {
    return false;
  }
}

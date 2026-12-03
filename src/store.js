// @ts-check
// On-disk state under BATON_HOME (default ~/Library/Application Support/Baton):
//   user-data/          the agent Chrome profile (site data imported here)
//   downloads/          Chrome's download.default_directory
//   spaces/<id>.json    one SpaceRecord per live task space
//   spaces/<id>.done    tombstone of a finished space, so its id is never reused
//   spaces/<id>.lease   pid of the `baton run` driving the space
//   spaces/<id>.control "user" or "stopped" while the human has taken the space over or stopped it
//   spaces/<id>.actions.jsonl  the live timeline of a space (actions.js), deleted when it finishes
//   spaces/<id>.<label>.snapshot.json  the lines of a page's last snapshot, once the agent asked for a
//                       delta on it (delta.js); page text, so 0600 and deleted with the page or the space
//   launch.lock         held while starting or stopping Chrome
//   browser.json        the agent Chrome's pid and endpoint as last confirmed by the process table (browser.js)
//   redirect.json       the pid of the redirect-opens.jxa watcher and of the Chrome it watches (browser.js)
//   overlay.json        the overlay setting, {"cursor": true} after `baton overlay --cursor on` (overlay.js)
//   overlay-listener.json  the pid, Chrome pid and version of the overlay listener (overlay-listener.js)
//   overlay-listener.lock  held by the one overlay listener that runs
//   raised              when Show window or a raising handOff last activated the agent Chrome, in epoch ms
//   diagnostics/        render-hang-<time>.json: what an agent Chrome that stopped rendering looked like
//                       before Baton restarted it, the newest 20 (render-hang.js)
//   imported/           read-only snapshots of imported history and bookmarks, for history.search()
//   cache/              Node compile cache

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeActions } from "./actions.js";
import { BatonError } from "./errors.js";

/** @typedef {"user" | "stopped" | null} Control */
/** @typedef {"running" | "waiting" | "idle" | "stopped"} SpaceState */
/** @typedef {"agent" | "popup" | "adopted"} PageOrigin */
/** @typedef {import("./refs.js").RefTable} RefTable */
/** @typedef {import("./delta.js").Baseline} Baseline */
/** @typedef {{ label: string, targetId: string, origin: PageOrigin, refs?: RefTable }} PageRecord */
/**
 * `agent` and `startedAt` are set once at creation; records written before them have neither.
 * `helpReason` is present while a `requestHelp()` waits for the user. `nextStep` is the step a run was
 * about to take when it found the space taken over, for the overlay to show. `kept` marks the pages a
 * `finish({ keep })` left to the user, which carry no overlay. `finishedBy: "idle"` marks a
 * tombstone of a space baton finished because nobody used it (space.js, finishUnneededSpaces).
 * @typedef {{ text: string, at: string }} NextStep
 * @typedef {{ id: number, name: string, nextLabel: number, pages: PageRecord[], agent?: string, startedAt?: string, helpReason?: string, nextStep?: NextStep, kept?: true, finishedBy?: "idle" }} SpaceRecord
 */
/** @typedef {{ state: "live", record: SpaceRecord } | { state: "finished", finishedBy?: "idle" } | { state: "missing" }} LoadResult */

/** A space nobody has used for this long (no run, no user control, no help request) is finished by the next baton call. */
export const IDLE_FINISH_MINUTES = 30;

export class SpaceBusyError extends BatonError {
  /** @param {number} id @param {number} pid */
  constructor(id, pid) {
    super("space-busy", `task space ${id} is in use by another baton run (pid ${pid}); wait for it to finish, do not create a new space`);
    this.spaceId = id;
    this.holderPid = pid;
  }
}

/** Where Baton keeps its data when BATON_HOME is not set. Baton runs on macOS only; on Windows this would be %APPDATA%\Baton. */
function defaultHome() {
  return path.join(os.homedir(), "Library", "Application Support", "Baton");
}

export function batonHome() {
  return path.resolve(process.env.BATON_HOME || defaultHome());
}

/** @param {string} home */
export function paths(home) {
  return {
    home,
    userData: path.join(home, "user-data"),
    downloads: path.join(home, "downloads"),
    spaces: path.join(home, "spaces"),
    cache: path.join(home, "cache"),
    imported: path.join(home, "imported"),
    launchLock: path.join(home, "launch.lock"),
    endpoint: path.join(home, "browser.json"),
    redirect: path.join(home, "redirect.json"),
    overlay: path.join(home, "overlay.json"),
    overlayListener: path.join(home, "overlay-listener.json"),
    raised: path.join(home, "raised"),
    diagnostics: path.join(home, "diagnostics"),
  };
}
/** @typedef {ReturnType<typeof paths>} Paths */

/** @param {Paths} p */
export function ensureDirs(p) {
  for (const dir of [p.home, p.userData, p.downloads, p.spaces, p.cache, p.imported]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

const recordFile = (/** @type {Paths} */ p, /** @type {number} */ id) => path.join(p.spaces, `${id}.json`);
const doneFile = (/** @type {Paths} */ p, /** @type {number} */ id) => path.join(p.spaces, `${id}.done`);

/** Writes `content` to `file` only if `file` does not exist, and never exposes a half-written file. */
function createExclusive(/** @type {string} */ file, /** @type {string} */ content) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "EEXIST") return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Allocates the next id by exclusive create, so two concurrent creators never share an id and no
 * counter file is shared. Finished ids stay reserved by their tombstones.
 * @param {Paths} p @param {string} name @param {string} [agent] the creating agent's display name @returns {SpaceRecord}
 */
export function createSpace(p, name, agent = "Agent") {
  const used = fs.readdirSync(p.spaces).map((f) => /^(\d+)\.(json|done)$/.exec(f)).filter((m) => m !== null).map((m) => Number(m[1]));
  const startedAt = new Date().toISOString();
  for (let id = Math.max(0, ...used) + 1; ; id++) {
    /** @type {SpaceRecord} */
    const record = { id, name, nextLabel: 1, pages: [], agent, startedAt };
    if (createExclusive(recordFile(p, id), JSON.stringify(record, null, 1))) return record;
  }
}

/** @param {Paths} p @param {number} id @returns {LoadResult} */
export function loadSpace(p, id) {
  let text;
  try {
    text = fs.readFileSync(recordFile(p, id), "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
    return finishedState(p, id);
  }
  return { state: "live", record: parseSpaceRecord(text, id) };
}

/** @param {Paths} p @param {number} id @returns {LoadResult} */
function finishedState(p, id) {
  let text;
  try {
    text = fs.readFileSync(doneFile(p, id), "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return { state: "missing" };
    throw e;
  }
  try {
    return JSON.parse(text)?.finishedBy === "idle" ? { state: "finished", finishedBy: "idle" } : { state: "finished" };
  } catch {
    return { state: "finished" };
  }
}

/** Boundary parse of an on-disk record. @param {string} text @param {number} id @returns {SpaceRecord} */
export function parseSpaceRecord(text, id) {
  // Records written before the control file existed carry `ownership`; it no longer means anything.
  const { ownership: _ownership, ...r } = JSON.parse(text) ?? {};
  const ok =
    r && r.id === id && typeof r.name === "string" &&
    Number.isInteger(r.nextLabel) && Array.isArray(r.pages) &&
    r.pages.every((/** @type {any} */ pg) => typeof pg.label === "string" && typeof pg.targetId === "string" && ["agent", "popup", "adopted"].includes(pg.origin));
  if (!ok) throw new Error(`task space record ${id} is corrupt`);
  if (r.nextStep !== undefined && !(typeof r.nextStep?.text === "string" && typeof r.nextStep.at === "string")) delete r.nextStep;
  return { ...r, pages: r.pages.map((/** @type {PageRecord} */ pg) => (pg.refs && !Number.isInteger(pg.refs.next) ? { ...pg, refs: retire(pg.refs) } : pg)) };
}

/**
 * A table written before baton named refs itself holds Playwright's numbers. Its refs cannot be resolved
 * any more, and new names start above every number it printed, so none of them ever means a new element.
 * @param {{ refs: Record<string, unknown> }} old @returns {RefTable}
 */
function retire(old) {
  const numbers = Object.keys(old.refs).map((k) => Number(/(\d+)$/.exec(k)?.[1] ?? 0));
  return { url: "", loaderId: "", processNonce: "", next: Math.max(0, ...numbers) + 1, refs: {} };
}

/** Write tmp + rename(2): a crash mid-write leaves the previous record. @param {Paths} p @param {SpaceRecord} record */
export function saveSpace(p, record) {
  const file = recordFile(p, record.id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Leaves a tombstone so the id is never handed out again, and deletes the space's timeline and snapshot
 * baselines. Idempotent.
 * @param {Paths} p @param {number} id
 */
export function finishSpace(p, id) {
  try {
    fs.renameSync(recordFile(p, id), doneFile(p, id));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
  removeActions(p, id);
  for (const f of fs.readdirSync(p.spaces)) if (f.startsWith(`${id}.`) && f.endsWith(".snapshot.json")) fs.rmSync(path.join(p.spaces, f), { force: true });
}

const baselineFile = (/** @type {Paths} */ p, /** @type {number} */ id, /** @type {string} */ label) => path.join(p.spaces, `${id}.${encodeURIComponent(label)}.snapshot.json`);

/** Whether the agent has asked for a delta on this page: the only cost a plain snapshot pays. @param {Paths} p @param {number} id @param {string} label */
export function hasBaseline(p, id, label) {
  return fs.existsSync(baselineFile(p, id, label));
}

/**
 * Boundary parse of a page's baseline; anything unreadable counts as none, so the next delta is a full
 * snapshot and replaces it.
 * @param {Paths} p @param {number} id @param {string} label @returns {Baseline | undefined}
 */
export function readBaseline(p, id, label) {
  try {
    const b = JSON.parse(fs.readFileSync(baselineFile(p, id, label), "utf8"));
    const ok = typeof b?.url === "string" && typeof b.loaderId === "string" && typeof b.scope === "string" && Number.isFinite(b.takenAt) && Array.isArray(b.lines) && b.lines.every((/** @type {unknown} */ l) => typeof l === "string");
    return ok ? b : undefined;
  } catch {
    return undefined;
  }
}

/** tmp + rename(2), 0600. @param {Paths} p @param {number} id @param {string} label @param {Baseline} baseline */
export function writeBaseline(p, id, label, baseline) {
  const file = baselineFile(p, id, label);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(baseline), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** @param {Paths} p @param {number} id @param {string} label */
export function removeBaseline(p, id, label) {
  fs.rmSync(baselineFile(p, id, label), { force: true });
}

/** @param {Paths} p @returns {SpaceRecord[]} */
export function listSpaces(p) {
  /** @type {SpaceRecord[]} */
  const out = [];
  for (const f of fs.readdirSync(p.spaces)) {
    const m = /^(\d+)\.json$/.exec(f);
    if (!m) continue;
    const loaded = loadSpace(p, Number(m[1]));
    if (loaded.state === "live") out.push(loaded.record);
  }
  return out.sort((a, b) => a.id - b.id);
}

const controlFile = (/** @type {Paths} */ p, /** @type {number} */ id) => path.join(p.spaces, `${id}.control`);

/**
 * Anything other than the two known words counts as "user": an unreadable control file must stop the
 * agent, not let it carry on.
 * @param {Paths} p @param {number} id @returns {Control}
 */
export function readControl(p, id) {
  let text;
  try {
    text = fs.readFileSync(controlFile(p, id), "utf8").trim();
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
  return text === "stopped" ? "stopped" : "user";
}

/** @param {Paths} p @param {number} id @param {"user" | "stopped"} value */
export function writeControl(p, id, value) {
  const file = controlFile(p, id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, value, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Removes `user` and never `stopped`. The file is claimed by rename first, so a `stopped` written
 * between the read and the removal is put back instead of being deleted.
 * @param {Paths} p @param {number} id @returns {Control} the control after the call
 */
export function clearUserControl(p, id) {
  const file = controlFile(p, id);
  const claimed = `${file}.${process.pid}.clearing`;
  try {
    fs.renameSync(file, claimed);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return readControl(p, id);
    throw e;
  }
  if (fs.readFileSync(claimed, "utf8").trim() === "stopped") {
    fs.renameSync(claimed, file);
    return "stopped";
  }
  fs.rmSync(claimed);
  return readControl(p, id);
}

/** The pid of the live process holding the space's lease. @param {Paths} p @param {number} id */
export function leaseHolder(p, id) {
  const pid = readPid(path.join(p.spaces, `${id}.lease`));
  return pid !== undefined && isAlive(pid) ? pid : undefined;
}

/** @param {Control} control @param {number | undefined} leasePid @returns {SpaceState} */
export function spaceState(control, leasePid) {
  if (control === "stopped") return "stopped";
  if (control === "user") return "waiting";
  return leasePid === undefined ? "idle" : "running";
}

/** When the control file was last written, in ms; undefined while there is none. @param {Paths} p @param {number} id */
export function controlWrittenAt(p, id) {
  try {
    return fs.statSync(controlFile(p, id)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** When the space last changed: its record or its control file. @param {Paths} p @param {number} id */
export function spaceUpdatedAt(p, id) {
  const times = [recordFile(p, id), controlFile(p, id)].flatMap((f) => {
    try {
      return [fs.statSync(f).mtimeMs];
    } catch {
      return [];
    }
  });
  return new Date(Math.max(0, ...times)).toISOString();
}

/** When the space was last used, in ms: the newest of its record, control file and timeline. @param {Paths} p @param {number} id */
export function spaceLastUsed(p, id) {
  const files = [recordFile(p, id), controlFile(p, id), path.join(p.spaces, `${id}.actions.jsonl`)];
  return Math.max(0, ...files.flatMap((f) => {
    try {
      return [fs.statSync(f).mtimeMs];
    } catch {
      return [];
    }
  }));
}

/** Drops pages whose target no longer exists (closed by the human, crashed). Pure. */
export function reconcile(/** @type {SpaceRecord} */ record, /** @type {ReadonlySet<string>} */ liveTargets) {
  return { ...record, pages: record.pages.filter((pg) => liveTargets.has(pg.targetId)) };
}

/** @param {number} pid */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
}

/** @param {string} file @returns {number | undefined} */
function readPid(file) {
  try {
    const pid = Number(fs.readFileSync(file, "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** @typedef {{ release(): void }} Lock */

/**
 * Exclusive pid lock file. A lock whose pid is dead is reclaimed. Reclaiming happens under a guard file,
 * because two reclaimers that both unlink-then-create could each end up believing they hold the lock.
 * @param {string} file @returns {Lock | { holder: number }}
 */
export function tryLock(file) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (createExclusive(file, String(process.pid))) {
      const release = () => {
        if (readPid(file) === process.pid) fs.rmSync(file, { force: true });
        process.off("exit", release);
      };
      process.on("exit", release);
      return { release };
    }
    const holder = readPid(file);
    if (holder !== undefined && isAlive(holder)) return { holder };
    const guard = `${file}.reclaim`;
    if (createExclusive(guard, String(process.pid))) {
      if (readPid(file) === holder) fs.rmSync(file, { force: true });
      fs.rmSync(guard, { force: true });
    } else {
      const guardPid = readPid(guard);
      if (guardPid !== undefined && !isAlive(guardPid)) fs.rmSync(guard, { force: true });
    }
  }
  throw new Error(`could not acquire ${file}`);
}

/** @param {Paths} p @param {number} id @returns {Lock} */
export function acquireLease(p, id) {
  const r = tryLock(path.join(p.spaces, `${id}.lease`));
  if ("holder" in r) throw new SpaceBusyError(id, r.holder);
  return r;
}

/** Waits for the launch lock (another process may be starting Chrome). @param {Paths} p @returns {Promise<Lock>} */
export async function acquireLaunchLock(p, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = tryLock(p.launchLock);
    if (!("holder" in r)) return r;
    if (Date.now() > deadline) throw new Error(`another baton process (pid ${r.holder}) is starting or stopping Chrome`);
    await new Promise((res) => setTimeout(res, 100));
  }
}

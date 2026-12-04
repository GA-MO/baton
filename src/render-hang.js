// @ts-check
// What an agent Chrome that stopped rendering looked like, saved just before Baton restarts it, so the
// cause can be read afterwards instead of guessed: diagnostics/render-hang-<time>.json in BATON_HOME.

import fs from "node:fs";
import path from "node:path";
import { getJson } from "./cdp.js";
import { platform } from "./platform/index.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./browser.js").RenderCheck} RenderCheck */
/** @typedef {{ previous: string | null } | null} AfterRestart null for the Chrome about to be restarted; for the new one that failed too, the file saved for the old one, if it was */

/** The restart waits this long at most for the evidence; a source that has not answered by then is recorded as such. */
const BUDGET_MS = 1800;
const KEEP = 20;
const FILE = /^render-hang-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/;

/**
 * Saves the evidence and returns its path. Keeps the newest 20 files.
 * @param {Paths} p @param {{ pid: number, port: number }} chrome @param {RenderCheck} check @param {AfterRestart} [afterRestart]
 * @returns {Promise<string>}
 */
export async function recordRenderHang(p, chrome, check, afterRestart = null) {
  const at = new Date();
  const evidence = { afterRestart, ...(await collect(p, chrome, check, at)) };
  fs.mkdirSync(p.diagnostics, { recursive: true, mode: 0o700 });
  const file = path.join(p.diagnostics, `render-hang-${at.toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  for (const old of hangFiles(p).slice(0, -KEEP)) fs.rmSync(path.join(p.diagnostics, old), { force: true });
  return file;
}

/**
 * For `baton status`: the newest saved render hang, or null when there is none. A directory that
 * cannot be read is reported in the field, so it never takes the rest of `status` down.
 * @param {Paths} p @returns {{ at: string, file: string } | { error: string } | null}
 */
export function lastRenderHang(p) {
  let names;
  try {
    names = hangFiles(p);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return { error: `cannot read ${p.diagnostics}: ${/** @type {Error} */ (e).message}` };
  }
  const name = names.at(-1);
  const m = name === undefined ? null : FILE.exec(name);
  return m ? { at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`, file: path.join(p.diagnostics, /** @type {string} */ (name)) } : null;
}

/** Evidence file names, oldest first; their names sort by time. Other files in the directory are not Baton's to touch. @param {Paths} p */
function hangFiles(p) {
  return fs
    .readdirSync(p.diagnostics, { withFileTypes: true })
    .filter((d) => d.isFile() && FILE.test(d.name))
    .map((d) => d.name)
    .sort();
}

/**
 * Every source runs at once under one deadline. A source that fails or misses it reads `{ error }`, so
 * a Chrome too broken to answer still leaves a file that says so.
 * @param {Paths} p @param {{ pid: number, port: number }} chrome @param {RenderCheck} check @param {Date} at
 */
async function collect(p, chrome, check, at) {
  const deadline = at.getTime() + BUDGET_MS;
  const procs = profileProcesses(p.userData);
  const pids = procs.then((list) => list.map((proc) => proc.pid));
  const [processes, openFiles, version, versionOnDisk, targets, memory, systemLog] = await Promise.all([
    within(procs, deadline),
    within(pids.then(platform.diagnostics.openFiles), deadline),
    within(getJson(chrome.port, "/json/version").then((v) => String(/** @type {any} */ (v).Browser)), deadline),
    within(platform.diagnostics.versionOnDisk(), deadline),
    within(getJson(chrome.port, "/json/list").then(countByType), deadline),
    within(platform.diagnostics.memory(), deadline),
    within(pids.then(platform.diagnostics.systemLog), deadline),
  ]);
  const browser = Array.isArray(processes) ? processes.find((proc) => proc.pid === chrome.pid) : undefined;
  return {
    at: at.toISOString(),
    check: { waitedMs: check.ms, title: check.title ?? null, error: check.error ?? null },
    chrome: { pid: chrome.pid, port: chrome.port, uptime: browser?.etime ?? null, version, versionOnDisk },
    processes: Array.isArray(processes) && !("error" in openFiles) ? processes.map((proc) => ({ ...proc, openFiles: openFiles.get(proc.pid) ?? null })) : processes,
    targets,
    memory,
    systemLog,
  };
}

/**
 * @template T @param {Promise<T>} promise @param {number} deadline
 * @returns {Promise<T | { error: string }>}
 */
function within(promise, deadline) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), { error: `no answer within ${BUDGET_MS} ms` })));
  const settled = promise.then(
    (v) => v,
    (e) => ({ error: String(/** @type {Error} */ (e)?.message ?? e) }),
  );
  return /** @type {Promise<T | { error: string }>} */ (Promise.race([settled, late]).finally(() => clearTimeout(timer)));
}

/**
 * The browser and each helper on our profile. `type` is the browser, a renderer, the GPU process, or a
 * utility with its service, such as `utility network.mojom.NetworkService`.
 * @param {string} userData
 */
async function profileProcesses(userData) {
  return (await platform.diagnostics.processes(userData)).map(({ pid, command, state, stat, etime, rssMB }) => {
    const type = /--type=(\S+)/.exec(command)?.[1];
    const service = /--utility-sub-type=(\S+)/.exec(command)?.[1];
    return { pid, type: type === undefined ? "browser" : service ? `${type} ${service}` : type, state, stat, etime, rssMB };
  });
}

/** CDP targets by type, `page` always among them. @param {unknown} list @returns {Record<string, number>} */
function countByType(list) {
  if (!Array.isArray(list)) throw new Error("/json/list did not return a list");
  /** @type {Record<string, number>} */
  const counts = { page: 0 };
  for (const t of list) counts[String(t?.type)] = (counts[String(t?.type)] ?? 0) + 1;
  return counts;
}


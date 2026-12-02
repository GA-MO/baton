// @ts-check
// What an agent Chrome that stopped rendering looked like, saved just before Baton restarts it, so the
// cause can be read afterwards instead of guessed: diagnostics/render-hang-<time>.json in BATON_HOME.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getJson } from "./cdp.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./browser.js").RenderCheck} RenderCheck */
/** @typedef {{ previous: string | null } | null} AfterRestart null for the Chrome about to be restarted; for the new one that failed too, the file saved for the old one, if it was */

/** The restart waits this long at most for the evidence; a source that has not answered by then is recorded as such. */
const BUDGET_MS = 1800;
const KEEP = 20;
const LOG_LINES = 300;
const INFO_PLIST = "/Applications/Google Chrome.app/Contents/Info.plist";
const FILE = /^render-hang-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/;

/** The first letter of `ps -o stat`. T is a process stopped by a signal, as SIGSTOP leaves the network service. */
const PS_STATES = /** @type {Record<string, string>} */ ({ I: "idle", R: "running", S: "sleeping", T: "stopped", U: "uninterruptible wait", Z: "zombie" });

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
    within(pids.then(openFileCounts), deadline),
    within(getJson(chrome.port, "/json/version").then((v) => String(/** @type {any} */ (v).Browser)), deadline),
    within(run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", INFO_PLIST]).then((s) => s.trim()), deadline),
    within(getJson(chrome.port, "/json/list").then(countByType), deadline),
    within(memoryNow(), deadline),
    within(pids.then(recentLog), deadline),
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

/** @param {string} file @param {string[]} args @returns {Promise<string>} */
function run(file, args) {
  return new Promise((resolve, reject) =>
    execFile(file, args, { encoding: "utf8", timeout: BUDGET_MS, killSignal: "SIGKILL", maxBuffer: 16 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );
}

/**
 * The browser and each helper on our profile. `type` is the browser, a renderer, the GPU process, or a
 * utility with its service, such as `utility network.mojom.NetworkService`.
 * @param {string} userData
 */
async function profileProcesses(userData) {
  const flag = `--user-data-dir=${userData}`;
  const out = await run("/bin/ps", ["-axww", "-o", "pid=,stat=,etime=,rss=,command="]);
  return out.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(l);
    if (!m || !(m[5].includes(`${flag} `) || m[5].endsWith(flag))) return [];
    const type = /--type=(\S+)/.exec(m[5])?.[1];
    const service = /--utility-sub-type=(\S+)/.exec(m[5])?.[1];
    return [
      {
        pid: Number(m[1]),
        type: type === undefined ? "browser" : service ? `${type} ${service}` : type,
        state: PS_STATES[m[2][0]] ?? m[2],
        stat: m[2],
        etime: m[3],
        rssMB: Math.round(Number(m[4]) / 1024),
      },
    ];
  });
}

/**
 * Open file descriptors per pid, from lsof, which reads them from the kernel even for a stopped
 * process. Only numbered descriptors count: lsof also lists the cwd and mapped libraries.
 * @param {number[]} pids
 */
async function openFileCounts(pids) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  if (pids.length === 0) return counts;
  // lsof exits 1 when one of the pids has gone; what it printed still counts.
  const out = await run("/usr/sbin/lsof", ["-nP", "-b", "-w", "-F", "p", "-p", pids.join(",")]).catch((e) => (typeof e?.stdout === "string" && e.stdout ? e.stdout : Promise.reject(e)));
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (/^f\d+$/.test(line)) counts.set(pid, (counts.get(pid) ?? 0) + 1);
  }
  return counts;
}

/** CDP targets by type, `page` always among them. @param {unknown} list @returns {Record<string, number>} */
function countByType(list) {
  if (!Array.isArray(list)) throw new Error("/json/list did not return a list");
  /** @type {Record<string, number>} */
  const counts = { page: 0 };
  for (const t of list) counts[String(t?.type)] = (counts[String(t?.type)] ?? 0) + 1;
  return counts;
}

async function memoryNow() {
  const [level, swap] = (await run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level", "vm.swapusage"])).trim().split("\n");
  return {
    freeMB: Math.round(os.freemem() / 2 ** 20),
    totalMB: Math.round(os.totalmem() / 2 ** 20),
    memorystatusLevel: Number(level),
    swap: swap?.trim() ?? null,
    loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
  };
}

/** The last minute of the system log from our Chrome's processes, newest last. @param {number[]} pids */
async function recentLog(pids) {
  if (pids.length === 0) return [];
  const out = await run("/usr/bin/log", ["show", "--last", "1m", "--style", "compact", "--predicate", `processID IN {${pids.join(",")}}`]);
  return out
    .split("\n")
    .filter((l) => l && !l.startsWith("Timestamp "))
    .slice(-LOG_LINES);
}

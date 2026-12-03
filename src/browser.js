// @ts-check
// Lifecycle of the one shared agent Chrome. No daemon: the process table and the CDP endpoint are
// asked every time, so there is nothing to go stale. The two helper processes, redirect-opens.jxa and the
// overlay listener (overlay-listener.js), live exactly as long as the Chrome they serve.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectCdp, getJson } from "./cdp.js";
import { BatonError } from "./errors.js";
import { startOverlayListener } from "./overlay.js";
import { cookieCount, undecryptableCookies } from "./imported.js";
import { recordRenderHang } from "./render-hang.js";
import { acquireLaunchLock, ensureDirs, isAlive } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */

export const CHROME_APP = "/Applications/Google Chrome.app";
const CHROME_BINARY = `${CHROME_APP}/Contents/MacOS/Google Chrome`;
export const WINDOW = { left: 40, top: 40, width: 1280, height: 800 };

export class BrowserUnavailableError extends BatonError {
  /** @param {string} message */
  constructor(message) {
    super("browser-unavailable", message);
  }
}

export function cdpPort() {
  const raw = process.env.BATON_PORT ?? "9333";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BrowserUnavailableError(`BATON_PORT must be a port number, got ${raw}`);
  return port;
}

/** @param {string} userData @param {number} port */
function launchArgs(userData, port) {
  return [
    `--user-data-dir=${userData}`, // Chrome 136+ refuses remote debugging on the default profile dir
    `--remote-debugging-port=${port}`,
    "--no-startup-window", // measured: without it even `open -g` raises Chrome over the user's app
    // Keeps session cookies (a back-office sign-in) across restarts. Chrome ignores a
    // restore_on_startup value written into Preferences (chrome://prefs-internals still shows the default),
    // so this flag is what does it. Measured: no window comes back and focus stays put.
    "--restore-last-session",
    "--no-first-run",
    "--no-default-browser-check",
    // Agent windows sit behind the user's apps; keep their timers and rendering at full speed.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    // Chrome 158 encrypts cookies with a second key (v11) in any user-data-dir but its own folder, and
    // deletes at startup every cookie it cannot decrypt.
    // Measured: with this flag the agent Chrome reads and writes v10 and drops cookies it wrote as v11.
    "--disable-features=KeychainKeyProviderUserDataDirProtection",
  ];
}

/** @typedef {{ pid: number, port: number | undefined }} ChromeProcess */

/** @param {string} userData */
function findChrome(userData) {
  return chromeProcesses(psLines(), userData);
}

/**
 * Main Chrome processes whose argv carries our exact --user-data-dir. A pid found here is the only way
 * Baton names its Chrome to macOS: the user's own Chrome has the same app name and bundle.
 * @param {{ pid: number, command: string }[]} lines @param {string} userData @returns {ChromeProcess[]}
 */
export function chromeProcesses(lines, userData) {
  const flag = `--user-data-dir=${userData}`;
  /** @type {ChromeProcess[]} */
  const found = [];
  for (const line of lines) {
    const { pid, command } = line;
    if (!command.startsWith(`${CHROME_BINARY} `) || command.includes(" --type=")) continue;
    if (!(command.includes(`${flag} `) || command.endsWith(flag))) continue;
    const m = /--remote-debugging-port=(\d+)/.exec(command);
    found.push({ pid, port: m ? Number(m[1]) : undefined });
  }
  return found;
}

/** Chrome's helper processes (renderers, GPU, network service) on our profile. @param {string} userData */
function helperPids(userData) {
  const flag = `--user-data-dir=${userData}`;
  return psLines()
    .filter((l) => l.command.includes(" --type=") && (l.command.includes(`${flag} `) || l.command.endsWith(flag)))
    .map((l) => l.pid);
}

function psLines() {
  const out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,rss=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
  return out.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), rssKB: Number(m[2]), command: m[3] }] : [];
  });
}

/** @param {number} port @returns {Promise<{ webSocketDebuggerUrl: string } | undefined>} */
async function cdpVersion(port) {
  try {
    return /** @type {any} */ (await getJson(port, "/json/version"));
  } catch {
    return undefined;
  }
}

/**
 * @typedef {{ state: "stopped" }
 *   | { state: "running", pid: number, port: number, wsUrl: string }
 *   | { state: "unresponsive", pid: number, port: number | undefined }
 *   | { state: "port-conflict", port: number }} BrowserState
 */

/** @param {Paths} p @param {number} port @returns {Promise<BrowserState>} */
export async function browserState(p, port) {
  const known = await knownEndpoint(p);
  if (known) return known;
  const [proc] = findChrome(p.userData);
  if (proc) {
    const v = proc.port === undefined ? undefined : await cdpVersion(proc.port);
    if (!v || proc.port === undefined) return { state: "unresponsive", pid: proc.pid, port: proc.port };
    /** @type {BrowserState} */
    const st = { state: "running", pid: proc.pid, port: proc.port, wsUrl: v.webSocketDebuggerUrl };
    writeEndpoint(p, st);
    return st;
  }
  // Any listener counts, not only a CDP endpoint: Chrome cannot open its debugging port on a port
  // another program holds, and would run on without one.
  return (await isListening(port)) ? { state: "port-conflict", port } : { state: "stopped" };
}

/**
 * The endpoint the process table last confirmed as our Chrome, if it still answers with the same
 * browser id. The id in webSocketDebuggerUrl is new for each Chrome launch, so a match is the same
 * process, and the `ps` scan (about 25 ms with 800 processes) is skipped. Anything else falls through
 * to the process table, so the file can be wrong but never trusted while wrong.
 * @param {Paths} p @returns {Promise<BrowserState | undefined>}
 */
async function knownEndpoint(p) {
  let known;
  try {
    known = JSON.parse(fs.readFileSync(p.endpoint, "utf8"));
  } catch {
    return undefined;
  }
  if (!Number.isInteger(known?.pid) || !Number.isInteger(known?.port) || typeof known?.wsUrl !== "string" || !isAlive(known.pid)) return undefined;
  const v = await cdpVersion(known.port);
  return v?.webSocketDebuggerUrl === known.wsUrl ? { state: "running", pid: known.pid, port: known.port, wsUrl: known.wsUrl } : undefined;
}

/** @param {Paths} p @param {{ pid: number, port: number, wsUrl: string }} st */
function writeEndpoint(p, st) {
  try {
    const tmp = `${p.endpoint}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: st.pid, port: st.port, wsUrl: st.wsUrl }), { mode: 0o600 });
    fs.renameSync(tmp, p.endpoint);
  } catch {
    // Only a shortcut: without it the next call scans the process table again.
  }
}

/** Whether something accepts TCP connections on 127.0.0.1:port, where Chrome opens its debugging port. @param {number} port */
function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (/** @type {boolean} */ open) => (socket.destroy(), resolve(open));
    socket.setTimeout(1000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** @param {BrowserState} st @param {number} port */
function refusal(st, port) {
  if (st.state === "port-conflict")
    return `port ${port} is in use by another program, so the agent Chrome cannot open its debugging port there. Choose a free port with BATON_PORT, for example BATON_PORT=${port + 1}`;
  if (st.state === "running" && st.port !== port) return `the agent Chrome is running on port ${st.port}, not ${port}; run \`baton stop\` first`;
  return undefined;
}

/**
 * Idempotent: returns the running endpoint, or launches Chrome windowless in the background, and
 * watches its activations and puts the overlay in its task space pages. A Chrome that answers CDP but
 * no longer renders a new page is restarted.
 * `meanwhile` runs while Chrome opens the check page, for work that needs only this process.
 * @param {Paths} p @param {number} port @param {() => void} [meanwhile] @returns {Promise<{ pid: number, port: number, wsUrl: string }>}
 */
export async function ensureRunning(p, port, meanwhile) {
  let st = await runningOrLaunched(p, port);
  const check = await withCdp(st.wsUrl, (send) => renders(send, meanwhile));
  if (!check.ok) st = await restartStuck(p, port, st, check);
  redirectOpens(p, st.pid, st.port);
  startOverlayListener(p, st.pid, st.port);
  return st;
}

/** @typedef {{ ok: boolean, ms: number, title?: string, error?: string }} RenderCheck title: the check page's last title seen */

/** A healthy agent Chrome shows the check page's title in 90 to 160 ms (measured). */
const RENDER_TIMEOUT = 10_000;
const RENDER_TITLE = "baton-render-check";

/**
 * Whether a new page renders: CDP answering is not enough. Measured with the network service stopped,
 * /json/version answered while every new tab, a data: URL included, stayed without a title. The check
 * page is a background window like every page Baton opens, because the user's agent Chrome refuses
 * `hidden` targets ("only when remote debugging is enabled") although a fresh profile takes them.
 * A failed check keeps what it saw for the evidence of a restart. `meanwhile` runs once Chrome has
 * been asked for the page, and blocks this process without delaying Chrome; what it throws is ignored.
 * @param {(method: string, params?: object) => Promise<any>} send browser-level CDP @param {() => void} [meanwhile] @returns {Promise<RenderCheck>}
 */
export async function renders(send, meanwhile = () => {}) {
  const started = Date.now();
  /** @type {string | undefined} */
  let targetId;
  /** @type {string | undefined} */
  let title;
  /** @type {string | undefined} */
  let error;
  let done = false;
  const check = (async () => {
    const created = send("Target.createTarget", { url: `data:text/html,<title>${RENDER_TITLE}</title>`, newWindow: true, background: true, ...WINDOW });
    // Its failure is not the browser's: the caller sees it again when it needs that work.
    try {
      meanwhile();
    } catch {}
    ({ targetId } = await created);
    if (done) send("Target.closeTarget", { targetId }).catch(() => {});
    while (!done) {
      ({ title } = (await send("Target.getTargetInfo", { targetId })).targetInfo);
      if (title === RENDER_TITLE) return true;
      await sleep(25);
    }
    return false;
  })();
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const timedOut = new Promise((resolve) => (timer = setTimeout(resolve, RENDER_TIMEOUT, false)));
  let ok = false;
  try {
    // A CDP error counts as a failed check: it comes when another process closes Chrome under this
    // one, and restartStuck then finds the new Chrome under the launch lock.
    ok = await Promise.race([check, timedOut]).catch((e) => ((error = String(e?.message ?? e)), false));
    return { ok, ms: Date.now() - started, title, error };
  } finally {
    done = true;
    clearTimeout(timer);
    check.catch(() => {});
    // A browser that failed the check may not answer this either, and is about to be restarted.
    const closed = targetId === undefined ? undefined : send("Target.closeTarget", { targetId }).catch(() => {});
    if (ok) await closed;
  }
}

/** @param {string} detail */
export function notRendering(detail) {
  return new BrowserUnavailableError(`the agent browser does not render pages: a new page showed nothing within ${RENDER_TIMEOUT / 1000} s ${detail}`);
}

/**
 * Restarts a Chrome that failed the render check, unless another baton process already has. What the
 * stuck Chrome looked like is saved first, and what the new one looks like when it fails the check too;
 * a failure to save either does not hold up the restart or its error.
 * @param {Paths} p @param {number} port @param {{ pid: number, port: number, wsUrl: string }} stuck @param {RenderCheck} check
 */
async function restartStuck(p, port, stuck, check) {
  /** @type {{ file: string | null, said: string } | undefined} */
  let before;
  const lock = await acquireLaunchLock(p);
  try {
    const now = await browserState(p, port);
    if (now.state === "running" && now.port === port && now.wsUrl !== stuck.wsUrl) {
      check = await withCdp(now.wsUrl, renders);
      if (check.ok) return now;
      stuck = now;
    }
    // No Chrome left means another run closed the stuck one between its check and this lock, and that
    // run saved the evidence; a second file would show only a Chrome that is gone.
    if ("pid" in now) {
      before = await saveHang(p, stuck, check, null);
      console.error(`baton: the agent Chrome (pid ${stuck.pid}) stopped rendering pages; restarting it. Pages open in it close; task spaces keep their ids. What it looked like ${before.said}`);
      await closeChrome(p, { polite: true, stuck: true });
    }
  } finally {
    lock.release();
  }
  const st = await runningOrLaunched(p, port);
  const again = await withCdp(st.wsUrl, renders);
  if (again.ok) return st;
  const after = await saveHang(p, st, again, { previous: before?.file ?? null });
  const saved = before ? `What the stuck Chrome looked like ${before.said}; what the new one (pid ${st.pid}) looks like ${after.said}` : `What the new Chrome (pid ${st.pid}) looks like ${after.said}`;
  throw notRendering(`even after a restart. Tell the user. ${saved}`);
}

/**
 * @param {Paths} p @param {{ pid: number, port: number }} chrome @param {RenderCheck} check @param {import("./render-hang.js").AfterRestart} afterRestart
 * @returns {Promise<{ file: string | null, said: string }>} said: how a sentence about the evidence ends
 */
function saveHang(p, chrome, check, afterRestart) {
  return recordRenderHang(p, chrome, check, afterRestart).then(
    (file) => ({ file, said: `is saved in ${file}` }),
    (e) => ({ file: null, said: `could not be saved: ${e?.message ?? e}` }),
  );
}

/** @param {Paths} p @param {number} port @returns {Promise<{ pid: number, port: number, wsUrl: string }>} */
async function runningOrLaunched(p, port) {
  let st = await browserState(p, port);
  if (st.state === "running" && st.port === port) return st;
  const lock = await acquireLaunchLock(p);
  try {
    st = await waitWhileUnresponsive(p, port, await browserState(p, port));
    const refused = refusal(st, port);
    if (refused) throw new BrowserUnavailableError(refused);
    if (st.state === "running") return st;
    if (!fs.existsSync(CHROME_BINARY)) throw new BrowserUnavailableError(`Google Chrome not found at ${CHROME_APP}`);
    ensureDirs(p);
    seedProfile(p);
    // A Cookies file that is not a database is Chrome's to replace; it must not stop the launch.
    const dropped = await undecryptableCookies(path.join(p.userData, "Default", "Cookies")).catch(() => 0);
    if (dropped)
      console.error(
        `baton: the agent Chrome deletes ${cookieCount(dropped)} as it starts, and the other cookies of their sites, because they use a key it does not read (Chrome 158 wrote them with its second key). Those sites sign the agent out: sign in again in the agent browser, or ask the user to run baton import`,
      );
    try {
      execFileSync("/usr/bin/open", ["-g", "-n", "-a", CHROME_APP, "--args", ...launchArgs(p.userData, port)]);
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        st = await browserState(p, port);
        if (st.state === "running") return st;
        await sleep(100);
      }
    } catch (e) {
      await closeChrome(p, { polite: false });
      throw e;
    }
    // A Chrome without its debugging port is of no use to anyone, so none is left running. It gets a
    // signal, not Browser.close: whatever answers on the port may be another program's browser.
    await closeChrome(p, { polite: false });
    const conflict = refusal(await browserState(p, port), port);
    throw new BrowserUnavailableError(conflict ?? `Chrome did not open its debugging port ${port} within 20 s`);
  } finally {
    lock.release();
  }
}

/** A Chrome that is still starting has a process but no endpoint yet. @param {Paths} p @param {number} port @param {BrowserState} st */
async function waitWhileUnresponsive(p, port, st) {
  const deadline = Date.now() + 15_000;
  while (st.state === "unresponsive" && Date.now() < deadline) {
    await sleep(200);
    st = await browserState(p, port);
  }
  if (st.state === "unresponsive")
    throw new BrowserUnavailableError(`agent Chrome (pid ${st.pid}) is running but its debugging port does not answer; run \`baton stop\``);
  return st;
}

/**
 * Written while Chrome is stopped, because Chrome owns these files while it runs. Downloads go to our
 * directory through Chrome's own setting: Browser.setDownloadBehavior is per client and reverts for
 * everyone when that client disconnects, which races between concurrent runs.
 *
 * Chrome's password manager and its sign-in prompts are browser windows outside the page: the live
 * view cannot show them, and they can come up over the user's apps. The prototype saw the "Sign in to
 * Chrome" window (chrome://intro) take the front on a fresh profile on a managed Mac despite
 * --no-first-run. `browser.first_run_finished` marks that first-run window as done, and
 * `signin.allowed_on_next_startup` is what Chrome copies into `signin.allowed` at startup (measured:
 * a `signin.allowed` written alone reads true again in chrome://prefs-internals). Chrome's "Translate this
 * page?" bubble came up on screen beside the agent window for a page in Thai, so translation is off.
 * @param {Paths} p
 */
export function seedProfile(p) {
  fs.mkdirSync(path.join(p.userData, "Default"), { recursive: true, mode: 0o700 });
  mergeJson(path.join(p.userData, "Default", "Preferences"), {
    download: { default_directory: p.downloads, prompt_for_download: false, directory_upgrade: true },
    savefile: { default_directory: p.downloads },
    profile: { exit_type: "Normal", exited_cleanly: true },
    credentials_enable_service: false,
    credentials_enable_autosignin: false,
    signin: { allowed: false, allowed_on_next_startup: false },
    translate: { enabled: false },
  });
  mergeJson(path.join(p.userData, "Local State"), { user_experience_metrics: { reporting_enabled: false }, browser: { first_run_finished: true } });
}

/** @param {string} file @param {Record<string, any>} patch */
function mergeJson(file, patch) {
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
  /** @param {any} into @param {any} from */
  const merge = (into, from) => {
    for (const [k, v] of Object.entries(from)) {
      if (v && typeof v === "object") into[k] = merge(into[k] && typeof into[k] === "object" ? into[k] : {}, v);
      else into[k] = v;
    }
    return into;
  };
  fs.writeFileSync(`${file}.baton.tmp`, JSON.stringify(merge(current, patch)));
  fs.renameSync(`${file}.baton.tmp`, file);
}

/** Idempotent. Closes only the Chrome whose argv carries our user-data-dir. @param {Paths} p @returns {Promise<"stopped" | "was-not-running">} */
export async function stop(p) {
  if (findChrome(p.userData).length === 0) return "was-not-running";
  const lock = await acquireLaunchLock(p);
  try {
    return await closeChrome(p, { polite: true });
  } finally {
    lock.release();
  }
}

/**
 * Closes our Chrome, with Browser.close first when `polite`, then by signal. The caller holds the launch lock.
 * @param {Paths} p @param {{ polite: boolean, stuck?: boolean }} how @returns {Promise<"stopped" | "was-not-running">}
 */
async function closeChrome(p, { polite, stuck = false }) {
  const procs = findChrome(p.userData);
  if (procs.length === 0) return "was-not-running";
  if (polite) {
    for (const proc of procs) {
      const v = proc.port === undefined ? undefined : await cdpVersion(proc.port);
      if (v) await browserClose(v.webSocketDebuggerUrl).catch(() => {});
    }
  }
  // A `stuck` Chrome that does not quit on Browser.close may be waiting on a stuck helper. Measured with
  // its network service stopped: once the helpers are killed it quits at once and removes its code sign
  // clone, which a signal to the browser leaves behind. A healthy Chrome that is slow to quit gets
  // SIGTERM instead, because the network service holds the cookies it has not written yet.
  const steps = polite ? [undefined, ...(stuck ? ["helpers"] : []), "SIGTERM", "SIGKILL"] : ["SIGTERM", "SIGKILL"];
  for (const step of steps) {
    if (step === "helpers") for (const pid of helperPids(p.userData)) killIfAlive(pid);
    else if (step) for (const proc of findChrome(p.userData)) process.kill(proc.pid, /** @type {NodeJS.Signals} */ (step));
    const deadline = Date.now() + 8_000;
    while (findChrome(p.userData).length > 0 && Date.now() < deadline) await sleep(150);
    if (findChrome(p.userData).length === 0) return "stopped";
  }
  throw new BrowserUnavailableError("agent Chrome did not exit");
}

/** @param {number} pid */
function killIfAlive(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone: a helper exits with its browser.
  }
}

/** @param {string} wsUrl */
function browserClose(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => (ws.close(), reject(new Error("Browser.close timed out"))), 3000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    ws.onmessage = () => (clearTimeout(timer), ws.close(), resolve(undefined));
    ws.onclose = () => (clearTimeout(timer), resolve(undefined));
    ws.onerror = () => (clearTimeout(timer), reject(new Error("CDP connection failed")));
  });
}

/**
 * Browser-level CDP over a short-lived connection, for CLI commands that do not need Playwright.
 * @template T @param {string} wsUrl @param {(send: (method: string, params?: object) => Promise<any>) => Promise<T>} fn @returns {Promise<T>}
 */
export async function withCdp(wsUrl, fn) {
  const cdp = await connectCdp(wsUrl);
  try {
    return await fn((method, params) => cdp.send(method, params));
  } finally {
    cdp.close();
  }
}

/** For `baton status`: page count and summed RSS of every process on our profile (overcounts shared pages). @param {Paths} p @param {number} port */
export async function browserStats(p, port) {
  const flag = `--user-data-dir=${p.userData}`;
  const rssKB = psLines()
    .filter((l) => l.command.includes(`${flag} `) || l.command.endsWith(flag))
    .reduce((sum, l) => sum + l.rssKB, 0);
  const targets = await pageTargets(port);
  return { pages: targets.size, targets, rssMB: Math.round(rssKB / 1024) };
}

/** The browser's open pages by target id; empty when it does not answer. @param {number} port */
export async function pageTargets(port) {
  /** @type {Map<string, { url: string, title: string }>} */
  const targets = new Map();
  try {
    const list = /** @type {any[]} */ (await getJson(port, "/json/list"));
    for (const t of list) if (t.type === "page") targets.set(String(t.id), { url: String(t.url), title: String(t.title) });
  } catch {}
  return targets;
}

/**
 * Brings the agent Chrome in front of the user's apps, on the tab `selectTab` selects, for an explicit
 * "show me" from the user or a handOff with raise. Target.activateTarget alone does not always change
 * the frontmost app, so the app is activated by pid; activating by name could pick the user's own
 * Chrome. When it does activate the app, it does so before the pid activation, so the time goes into
 * `raised` first: that tells redirect-opens.jxa the user asked for both (measured: written after
 * activateTarget, the watcher handed a Show window on to the user's Chrome).
 * @template T @param {Paths} p @param {() => Promise<T | undefined>} selectTab @returns {Promise<T | undefined>}
 */
export async function raiseAgentChrome(p, selectTab) {
  fs.writeFileSync(p.raised, String(Date.now()), { mode: 0o600 });
  const selected = await selectTab();
  const [proc] = findChrome(p.userData);
  if (selected === undefined || !proc || process.platform !== "darwin") return selected;
  execFileSync("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${proc.pid}).activateWithOptions($.NSApplicationActivateIgnoringOtherApps)`,
  ]);
  return selected;
}

export const REDIRECT_OPENS = fileURLToPath(new URL("redirect-opens.jxa", import.meta.url));

/**
 * Starts `redirect-opens.jxa` for this Chrome unless one already runs for it. Launch Services sends a
 * Dock click, Spotlight or Finder open of Chrome to the agent Chrome when it started first, even while
 * the user's own Chrome runs (measured); the script hands each such open to the user's Chrome.
 * redirect.json is a shortcut like browser.json: a watcher that died is started again by the next call.
 * @param {Paths} p @param {number} chromePid @param {number} port
 */
export function redirectOpens(p, chromePid, port) {
  if (process.platform !== "darwin") return;
  try {
    const known = JSON.parse(fs.readFileSync(p.redirect, "utf8"));
    if (known.chrome === chromePid && Number.isInteger(known.pid) && isAlive(known.pid)) return;
  } catch {}
  const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", REDIRECT_OPENS, String(chromePid), CHROME_APP, String(port), p.raised], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  try {
    if (child.pid === undefined) return;
    const tmp = `${p.redirect}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: child.pid, chrome: chromePid }), { mode: 0o600 });
    fs.renameSync(tmp, p.redirect);
  } catch {
    // Only a shortcut: without it the next call starts a second watcher for the same Chrome.
  }
}

/** True while any Chrome process holds our profile (import must not replace Cookies under it). @param {Paths} p */
export function isProfileInUse(p) {
  return findChrome(p.userData).length > 0;
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

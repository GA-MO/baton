// @ts-check
// A Dock, Spotlight or Finder open of Chrome must reach the user's own Chrome, never the agent Chrome,
// even when the agent Chrome started first; Show window must still bring the agent Chrome in front; and
// when the agent Chrome takes the front by itself, the app that had it gets it back and the user's
// Chrome is left alone; a link opened in another app moves to the user's Chrome and leaves no tab in
// the agent Chrome. Launch Services routes an open to the running instance of the bundle, so this
// runs both Chromes from a clone of Chrome.app under its own bundle id: no open in this script can reach
// the user's real Chrome or their real agent Chrome. The "user's Chrome" is a scratch profile, named to
// the watcher through BATON_USERS_CHROME_ARGS. A script cannot click the Dock, so each open writes the
// time into BATON_TEST_CLICK, which the watcher reads as a click outside the agent's windows. Both
// Chromes use a mock keychain, so the clone never asks for the user's Chrome Safe Storage key. The opens
// activate the scratch Chromes, so this takes the front from the user's app for a few seconds; it never
// activates an app it did not start, and the agent Chrome's own activation hands the front back to the
// app the user was in.
// Prints one JSON line per check and exits 1 if any fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9596 node test/e2e/opens.js
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { USERS_CHROME_FLAGS, quitChrome, scratchEnv, sleep } from "./harness.js";

const { home, port, env } = scratchEnv();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = path.dirname(home);
const CLONE = path.join(SCRATCH, "baton-chrome-clone.app");
const BIN = `${CLONE}/Contents/MacOS/Google Chrome`;
const AGENT_DATA = path.join(home, "agent");
const USERS_DATA = path.join(home, "users-chrome");
const RAISED = path.join(home, "raised");
const CLICK = path.join(home, "click");
/** The user's Chrome gets a debugging port of its own, so this script can minimize its window. */
const USERS_PORT = port + 3;
const USERS_ARGS = [`--user-data-dir=${USERS_DATA}`, ...USERS_CHROME_FLAGS, `--remote-debugging-port=${USERS_PORT}`];
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};

/** @param {string} code */
const jxa = (code) => execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); ObjC.import("CoreGraphics"); ${code}`], { encoding: "utf8" }).trim();
const front = () => /** @type {{ pid: number, bundle: string }} */ (JSON.parse(jxa(`const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; JSON.stringify({ pid: a.processIdentifier, bundle: ObjC.unwrap(a.bundleIdentifier) })`)));
const user = front();
if (/google\.chrome|baton|loginwindow/i.test(user.bundle)) throw new Error(`${user.bundle} is the frontmost app; unlock the screen or bring another app to the front, and run again`);

/** The clone of the installed Chrome under its own bundle id, made again when Chrome updates. */
function clone() {
  const version = (/** @type {string} */ appPath) => /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(fs.readFileSync(`${appPath}/Contents/Info.plist`, "utf8"))?.[1];
  if (fs.existsSync(CLONE) && version(CLONE) === version("/Applications/Google Chrome.app")) return;
  fs.rmSync(CLONE, { recursive: true, force: true });
  execFileSync("/bin/cp", ["-cR", "/Applications/Google Chrome.app", CLONE]);
  // A staged update leaves a second framework version, which an ad hoc signature refuses.
  const versions = `${CLONE}/Contents/Frameworks/Google Chrome Framework.framework/Versions`;
  const current = fs.readlinkSync(`${versions}/Current`);
  for (const v of fs.readdirSync(versions)) if (v !== "Current" && v !== current) fs.rmSync(`${versions}/${v}`, { recursive: true });
  execFileSync("/usr/bin/plutil", ["-replace", "CFBundleIdentifier", "-string", "com.sbpdigital.baton.chrome-clone", `${CLONE}/Contents/Info.plist`]);
  execFileSync("/usr/bin/xattr", ["-cr", CLONE]);
  // Google's entitlements need Google's signature: the clone keeps none, or it does not start.
  execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", CLONE], { stdio: "ignore" });
}

const mains = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((l) => {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      return m && m[2].startsWith(`${BIN} `) && !m[2].includes(" --type=") ? [{ pid: Number(m[1]), command: m[2] }] : [];
    });
const pidOf = (/** @type {string} */ dir) => mains().find((c) => c.command.includes(`--user-data-dir=${dir}`))?.pid;
const tool = (/** @type {string} */ name) => {
  const bin = path.join(SCRATCH, `baton-${name}`);
  const src = path.join(HERE, `${name}.swift`);
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs) execFileSync("/usr/bin/swiftc", ["-O", "-o", bin, path.join(HERE, `${name}.swift`)]);
  return bin;
};
/** @param {number} p */
const windowCount = (p) => Number(jxa(`ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))).filter((w) => w.kCGWindowOwnerPID === ${p} && w.kCGWindowLayer === 0).length`));
const usersPages = async () => (await (await fetch(`http://127.0.0.1:${USERS_PORT}/json/list`)).json()).filter((/** @type {any} */ t) => t.type === "page").map((/** @type {any} */ t) => t.url);
const agentPages = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((/** @type {any} */ t) => t.type === "page").map((/** @type {any} */ t) => t.url);
/** Seconds since the user's last key, modifier or mouse press, as the watcher reads them. */
const idleSeconds = () => Number(jxa(`Math.min(...[10, 12, 1, 2, 3].map((t) => $.CGEventSourceSecondsSinceLastEventType(0, t)))`));

/** @type {import("node:child_process").ChildProcess[]} */
const children = [];
const stopClones = () => {
  for (const [dir, p] of /** @type {const} */ ([[AGENT_DATA, port], [USERS_DATA, USERS_PORT]])) {
    const pid = pidOf(dir);
    if (pid) quitChrome(p, pid);
  }
  for (const c of mains()) process.kill(c.pid, "SIGTERM");
  for (let i = 0; i < 30 && mains().length > 0; i++) execFileSync("/bin/sleep", ["0.2"]);
  try {
    // Crashpad outlives its Chrome, and names the clone by its /tmp path, not /private/tmp.
    execFileSync("/usr/bin/pkill", ["-f", `${CLONE.replace(/^\/private\//, "/")}/Contents/`]);
  } catch {}
};
process.on("exit", () => {
  for (const c of children) c.kill();
  stopClones();
});
for (const sig of /** @type {const} */ (["SIGINT", "SIGTERM"])) process.on(sig, () => process.exit(2));

clone();
/** Every activation and launch of a clone process, as "<ms> <event> <pid>". */
const events = /** @type {string[]} */ ([]);
const appwatch = spawn(tool("appwatch"), [path.basename(CLONE)], { stdio: ["ignore", "pipe", "ignore"] });
children.push(appwatch);
appwatch.stdout?.on("data", (d) => events.push(...String(d).trim().split("\n")));

// The agent Chrome as Baton starts it: windowed, no startup window, opened in the background.
execFileSync("/usr/bin/open", ["-g", "-n", "-a", CLONE, "--args", `--user-data-dir=${AGENT_DATA}`, `--remote-debugging-port=${port}`, "--no-startup-window", ...USERS_CHROME_FLAGS]);
for (let i = 0; i < 100 && !pidOf(AGENT_DATA); i++) await sleep(100);
await sleep(1500);
const agent = /** @type {number} */ (pidOf(AGENT_DATA));
const watcher = spawn("/usr/bin/osascript", ["-l", "JavaScript", path.join(HERE, "../../src/redirect-opens.jxa"), String(agent), CLONE, String(port), RAISED], {
  stdio: "ignore",
  env: { ...env, BATON_USERS_CHROME_ARGS: USERS_ARGS.join(" "), BATON_TEST_CLICK: CLICK },
});
children.push(watcher);
await sleep(1000);

/**
 * What Spotlight, Finder and a Dock click do: open the app without asking for a new instance, just after
 * a click outside the agent's windows. The arguments reach only a process this open starts, and keep it
 * off the user's real profile if Launch Services ever starts one. It waits until the user has not touched
 * a key or the mouse for 1.2 s, so the watcher cannot take the open for an app switch the user made.
 * With a link, it is what LINE, Mail or Slack do with one.
 * @param {string[]} links
 */
async function openChrome(...links) {
  for (let i = 0; i < 120 && idleSeconds() < 1.2; i++) await sleep(250);
  const from = events.length;
  const pagesBefore = await agentPages();
  const usersBefore = pidOf(USERS_DATA);
  const usersWindowsBefore = usersBefore ? windowCount(usersBefore) : 0;
  const t0 = Date.now();
  fs.writeFileSync(CLICK, String(t0));
  execFileSync("/usr/bin/open", ["-a", CLONE, ...links, "--args", ...USERS_ARGS]);
  await sleep(4000);
  const users = pidOf(USERS_DATA);
  const mine = events.slice(from);
  // A Chrome that only passes a link to the one already running exits at once; it starts nothing.
  const ended = new Set(mine.filter((l) => l.split(" ")[1] === "terminate").map((l) => l.split(" ")[2]));
  const launched = new Set(mine.filter((l) => l.split(" ")[1] === "launch" && !ended.has(l.split(" ")[2])).map((l) => l.split(" ")[2]));
  const timeline = mine.map((l) => { const [ms, ...rest] = l.split(" "); return `+${Number(ms) - t0} ${rest.join(" ")}`; });
  const fields = mine.map((l) => { const [ms, event, pid, input] = l.split(" "); return { ms: Number(ms), event, pid: Number(pid), input: Number(input.slice("input=".length)) }; });
  const activated = (/** @type {number | undefined} */ pid) => fields.some((f) => f.event === "activate" && f.pid === pid);
  // The agent Chrome holds the front from each of its activations until the user's Chrome's next one.
  const switches = fields.filter((f) => f.event === "activate" && (f.pid === agent || f.pid === users));
  let agentFrontMs = 0;
  switches.forEach((f, i) => {
    if (f.pid === agent) agentFrontMs += (switches.slice(i + 1).find((g) => g.pid === users)?.ms ?? Date.now()) - f.ms;
  });
  // The user is at the machine: a switch that follows their own key or click by under 0.5 s is theirs.
  const usersAt = switches.at(-1)?.pid === users ? switches.at(-1)?.ms ?? Infinity : Infinity;
  const takenBy = fields.filter((f) => f.ms > usersAt && f.event === "front" && f.input >= 0.5);
  return {
    users,
    usersWasRunning: usersBefore === users,
    usersActivated: activated(users),
    usersInFront: usersAt < Infinity && takenBy.length === 0,
    agentFrontMs,
    stillInFrontAt4s: front().pid === users,
    takenBy,
    usersNewWindows: users ? windowCount(users) - usersWindowsBefore : 0,
    agentActivated: activated(agent),
    launched: launched.size,
    agentPagesBefore: pagesBefore,
    agentPagesAfter: await agentPages(),
    usersPagesAfter: users ? await usersPages() : [],
    timeline,
  };
}

const first = await openChrome();
check("with only the agent Chrome running, an open reaches it and starts the user's Chrome in front", first.agentActivated && first.users !== undefined && !first.usersWasRunning && first.usersInFront, first);
check("the open leaves no new-tab page in the agent profile", first.agentPagesAfter.length === 0, { pages: first.agentPagesAfter });
const second = await openChrome();
check("with the user's Chrome running too, an open still reaches the agent Chrome first", second.agentActivated, { timeline: second.timeline });
check("and the user's Chrome comes in front, without a new process or window", second.usersWasRunning && second.usersInFront && second.launched === 0 && second.usersNewWindows === 0, second);

/** One browser-level CDP call on a Chrome's own endpoint. @param {number} p @param {string} method @param {object} [params] */
async function browserCall(p, method, params = {}) {
  const { webSocketDebuggerUrl: url } = await (await fetch(`http://127.0.0.1:${p}/json/version`)).json();
  const ws = new WebSocket(url);
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ id: 1, method, params }));
  const reply = await new Promise((r) => (ws.onmessage = (m) => r(JSON.parse(String(m.data)))));
  ws.close();
  return /** @type {any} */ (reply).result;
}
// The user's Chrome runs with its only window minimized, as when its windows are not on screen.
const usersPage = (await (await fetch(`http://127.0.0.1:${USERS_PORT}/json/list`)).json()).find((/** @type {any} */ t) => t.type === "page");
const { windowId } = await browserCall(USERS_PORT, "Browser.getWindowForTarget", { targetId: usersPage.id });
await browserCall(USERS_PORT, "Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
await sleep(1000);
const minimized = await openChrome();
check("with the user's Chrome running and its window minimized, an open brings it in front and starts no process", minimized.usersWasRunning && minimized.usersActivated && minimized.launched === 0, minimized);
await browserCall(USERS_PORT, "Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });

// The agent Chrome has a window behind the user's apps, as it does while an agent works.
const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const cdp = new WebSocket(webSocketDebuggerUrl);
await new Promise((r) => (cdp.onopen = r));
cdp.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "about:blank", newWindow: true, background: true, left: 80, top: 80, width: 640, height: 420 } }));
await sleep(1000);
const third = await openChrome();
check("with an agent window open, an open brings the user's Chrome in front and leaves the agent's pages alone", third.agentActivated && third.usersInFront && third.agentPagesAfter.length === 1, third);

const LINK = "https://example.com/?from=baton-e2e";
// The agent's page shows a site of its own, as it does mid-task.
const working = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((/** @type {any} */ t) => t.type === "page");
const workingWs = new WebSocket(working.webSocketDebuggerUrl);
await new Promise((r) => (workingWs.onopen = r));
workingWs.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url: "data:text/html,agent" } }));
await sleep(1500);
workingWs.close();
const link = await openChrome(LINK);
check(
  "a link opened in another app goes to the user's Chrome, in front, and the agent keeps its own page",
  link.agentActivated && link.usersInFront && link.usersPagesAfter.includes(LINK) && link.launched === 0 && JSON.stringify(link.agentPagesAfter) === JSON.stringify(link.agentPagesBefore),
  link,
);

// Show window: the time goes into the marker, then the agent Chrome is activated by pid, as activateAgentChrome does.
for (let i = 0; i < 120 && idleSeconds() < 1.2; i++) await sleep(250);
const from = events.length;
fs.writeFileSync(RAISED, String(Date.now()));
jxa(`$.NSRunningApplication.runningApplicationWithProcessIdentifier(${agent}).activateWithOptions($.NSApplicationActivateIgnoringOtherApps)`);
await sleep(2500);
const users = pidOf(USERS_DATA);
check("Show window brings the agent Chrome in front and nothing hands it on", front().pid === agent && !events.slice(from).some((l) => l.split(" ")[1] === "activate" && Number(l.split(" ")[2]) === users), { front: front(), timeline: events.slice(from) });

// The agent Chrome activates itself (Page.bringToFront, as a page's own focus call does) with no input from
// the user. Hiding both scratch Chromes first hands the front to the app the user was in.
for (const p of [agent, users]) jxa(`$.NSRunningApplication.runningApplicationWithProcessIdentifier(${p}).hide`);
await sleep(800);
const userWasIn = front();
for (const p of [agent, users]) jxa(`$.NSRunningApplication.runningApplicationWithProcessIdentifier(${p}).unhide`);
fs.rmSync(RAISED, { force: true });
for (let i = 0; i < 120 && idleSeconds() < 1.2; i++) await sleep(250);
const selfFrom = events.length;
const agentPage = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((/** @type {any} */ t) => t.type === "page");
const pageWs = new WebSocket(agentPage.webSocketDebuggerUrl);
await new Promise((r) => (pageWs.onopen = r));
pageWs.send(JSON.stringify({ id: 1, method: "Page.bringToFront" }));
await sleep(2500);
pageWs.close();
const selfEvents = events.slice(selfFrom).map((l) => l.split(" "));
check(
  "when the agent Chrome activates itself, the app the user was in gets the front back and the user's Chrome is left alone",
  ![agent, users].includes(userWasIn.pid) &&
    selfEvents.some(([, e, p]) => e === "activate" && Number(p) === agent) &&
    front().pid === userWasIn.pid &&
    !selfEvents.some(([, e, p]) => (e === "activate" || e === "launch") && Number(p) !== agent),
  { userWasIn, front: front(), timeline: selfEvents.map((f) => f.join(" ")) },
);

const launches = [first, second, minimized, third].reduce((n, o) => n + o.launched, 0);
check("the opens started one process in all", launches === 1, { launches });

// The user's Chrome is not running: the link starts it on that link.
quitChrome(USERS_PORT, /** @type {number} */ (pidOf(USERS_DATA)));
await sleep(1000);
const cold = await openChrome(LINK);
check(
  "with the user's Chrome not running, a link starts it on that link and leaves no tab in the agent Chrome",
  cold.agentActivated && cold.users !== undefined && !cold.usersWasRunning && cold.usersPagesAfter.includes(LINK) && cold.launched === 1 && JSON.stringify(cold.agentPagesAfter) === JSON.stringify(cold.agentPagesBefore),
  cold,
);
cdp.close();
const failed = rows.filter((r) => !r.ok);
console.log(JSON.stringify({ summary: `${rows.length - failed.length}/${rows.length} ok` }));
process.exit(failed.length ? 1 : 0);

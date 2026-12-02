// @ts-check
// The agent Chrome is a windowed Chrome whose windows open behind the user's apps: on screen, but never
// the frontmost app unless Show window brings it in front. Through launch, newPage, popups and a second
// task space; the live view streams its page (still and animating) and takes clicks, keys, IME
// composition and the wheel; an agent's screenshots work, plain, full page, of an element and emulated;
// redirect-opens.jxa watches the agent Chrome and lets Show window through; runs after Show window, when
// macOS would let Chrome activate itself, never activate it. A second scratch Chrome
// stands in for the user's own Chrome and for the app the user was in.
// Prints one JSON line per check and exits 1 if any fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9566 [BATON_SCRATCH_APP=<a Baton.app built with its own bundle id>] node test/e2e/windows.js
// With BATON_SCRATCH_APP, that build is Baton: ⌘H or closing its window must hand the front to the app
// the user was in, not to the agent Chrome (needs Accessibility for the terminal).
// It activates only apps it started: the agent Chrome, the stand-in and the scratch Baton.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BATON, FIXTURES, USERS_CHROME_FLAGS, baton, fixtureServer, frontmost, liveClient, pageEval, quitChrome, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, port, env } = scratchEnv();
const SCRATCH = path.dirname(home);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};

/** @param {string} code */
const jxa = (code) => execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); ${code}`], { encoding: "utf8" }).trim();
const front = () => /** @type {{ pid: number, bundle: string }} */ (JSON.parse(jxa(`const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; JSON.stringify({ pid: a.processIdentifier, bundle: ObjC.unwrap(a.bundleIdentifier) })`)));
const mainChromes = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((l) => {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      return m && (m[2] === CHROME || m[2].startsWith(`${CHROME} `)) && !m[2].includes(" --type=") ? [{ pid: Number(m[1]), command: m[2] }] : [];
    });
const tool = (/** @type {string} */ name) => {
  const bin = path.join(SCRATCH, `baton-${name}`);
  const src = new URL(`${name}.swift`, import.meta.url).pathname;
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs) execFileSync("/usr/bin/swiftc", ["-O", "-o", bin, src]);
  return bin;
};

/** The apps this script started. It activates no other: never the user's own Chrome or their real agent Chrome. */
const ours = new Set();
/** Activation from a background process can be refused, so it is retried. @param {number} pid */
async function bringToFront(pid) {
  if (!ours.has(pid)) throw new Error(`refusing to activate ${pid}, which this script did not start`);
  for (let i = 0; i < 10 && front().pid !== pid; i++) {
    jxa(`$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions($.NSApplicationActivateIgnoringOtherApps)`);
    await sleep(400);
  }
  await sleep(300);
  return front().pid === pid;
}

/** On-screen window counts of `pid` as they change, from winwatch.swift. @param {number} pid */
function windows(pid) {
  const child = spawn(tool("winwatch"), [String(pid)], { stdio: ["ignore", "pipe", "ignore"] });
  process.on("exit", () => child.kill());
  /** @type {[number, number][]} */
  const changes = [];
  child.stdout.on("data", (d) => {
    for (const l of String(d).trim().split("\n")) changes.push(/** @type {[number, number]} */ (l.split(" ").map(Number)));
  });
  return { changes, now: () => changes.at(-1)?.[1] ?? -1, stop: () => child.kill() };
}

const user = front();
// The script takes the front for Show window and the scratch Baton; a Chrome or the real Baton in front
// would mean the user is looking at it.
if (/google\.chrome|com\.sbpdigital\.baton$|loginwindow/i.test(user.bundle)) throw new Error(`${user.bundle} is the frontmost app; bring another app to the front and run again`);
const SCRATCH_APP = process.env.BATON_SCRATCH_APP;
const scratchId = SCRATCH_APP && execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(SCRATCH_APP, "Contents/Info.plist")], { encoding: "utf8" }).trim();
if (scratchId === "com.sbpdigital.baton" || SCRATCH_APP?.startsWith("/Applications/")) throw new Error("BATON_SCRATCH_APP must be a scratch build with its own bundle id, never the installed Baton");
const others = new Set(mainChromes().map((c) => c.pid));

/** Activations of every Chrome and every app that takes the front, with the user's input recency. */
const events = /** @type {{ ms: number, event: string, pid: number, input: number }[]} */ ([]);
const appwatch = spawn(tool("appwatch"), ["Google Chrome.app"], { stdio: ["ignore", "pipe", "ignore"] });
process.on("exit", () => appwatch.kill());
appwatch.stdout.on("data", (d) => {
  for (const l of String(d).trim().split("\n")) {
    const [ms, event, pid, input] = l.split(" ");
    events.push({ ms: Number(ms), event, pid: Number(pid), input: Number(input.slice("input=".length)) });
  }
});

// The stand-in for the user's own Chrome: same app, the scratch profile the harness names to
// redirect-opens.jxa as the user's, with a window on screen. Chrome picks its debugging port.
const otherData = path.join(home, "users-chrome");
fs.mkdirSync(otherData, { recursive: true });
execFileSync("/usr/bin/open", ["-g", "-n", "-a", "/Applications/Google Chrome.app", "--args", `--user-data-dir=${otherData}`, ...USERS_CHROME_FLAGS, "--remote-debugging-port=0", "--no-startup-window"]);
for (let i = 0; i < 100 && !mainChromes().some((c) => c.command.includes(otherData)); i++) await sleep(100);
await sleep(1500);
const usersChrome = /** @type {{ pid: number }} */ (mainChromes().find((c) => c.command.includes(otherData)));
ours.add(usersChrome.pid);
const otherPort = Number(fs.readFileSync(path.join(otherData, "DevToolsActivePort"), "utf8").split("\n")[0]);
const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${otherPort}/json/version`)).json();
const otherWs = new WebSocket(webSocketDebuggerUrl);
await new Promise((r) => (otherWs.onopen = r));
otherWs.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "about:blank", newWindow: true, background: true, left: 60, top: 60, width: 500, height: 400 } }));
await sleep(800);
const usersWindows = windows(usersChrome.pid);

const server = await fixtureServer();
const sampler = frontmost(SCRATCH);
/** @type {import("node:child_process").ChildProcess | undefined} */
let batonApp;
// A check that throws must not leave a Chrome, the fixture server or the scratch Baton running.
process.on("exit", () => {
  batonApp?.kill();
  spawnSync(process.execPath, [BATON, "stop"], { env });
  quitChrome(otherPort, usersChrome.pid);
  server.kill();
});
for (const sig of /** @type {const} */ (["SIGINT", "SIGTERM"])) process.on(sig, () => process.exit(2));

runScript(env, `const t = await taskSpace("windows"); await t.page("p1").goto("${FIXTURES}/form.html");`);
const chrome = baton(env, "status").browser.pid;
ours.add(chrome);
check("the user's stand-in Chrome is another process", chrome !== usersChrome.pid && !others.has(chrome), { agent: chrome, users: usersChrome.pid });
const agentWindows = windows(chrome);
await sleep(1500);
check("after launch and the first page, its window is on screen and the agent Chrome is not in front", agentWindows.now() > 0 && front().pid !== chrome, { windows: agentWindows.now() });

// The live view on the first page while it is still the newest window, and on a still page: the case
// the full-bleed window meets first. Frames, the sharp frame, and every kind of input.
const evalPage = (/** @type {string} */ e) => pageEval(port, e);
const live = await liveClient(env, 1);
live.send({ type: "view", width: 1000, height: 700, dpr: 2 });
live.send({ type: "stream", on: true });
await sleep(1500);
const jpeg = live.frames.find((f) => f.meta.format === "jpeg");
const png = live.frames.find((f) => f.meta.sharp);
check("a still page streams a JPEG frame, then a sharp PNG", Boolean(jpeg && png && png.at >= jpeg.at), { frames: live.frames.map((f) => f.meta.format) });
baton(env, "space", "1", "takeover");
await live.waitFor((m) => m.type === "state" && m.control === "user", 3000);
const box = (/** @type {string} */ sel) => evalPage(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const click = async (/** @type {string} */ sel) => {
  const at = await box(sel);
  live.send({ type: "mouse", event: "mouseMoved", ...at, button: "none", buttons: 0 });
  live.send({ type: "mouse", event: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
  live.send({ type: "mouse", event: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
};
await click("#hit");
await sleep(500);
const got = /** @type {string[]} */ (await evalPage("window.__events.map((e) => e.text)"));
check("a click reaches the page", got.some((t) => t.startsWith("mousedown 0")), { events: got.slice(-2) });
await click("#user");
await sleep(100);
live.send({ type: "key", event: "rawKeyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] });
live.send({ type: "key", event: "keyUp", key: "a", code: "KeyA", keyCode: 65, modifiers: 4 });
for (const ch of "xyz") {
  const code = `Key${ch.toUpperCase()}`;
  live.send({ type: "key", event: "keyDown", key: ch, code, keyCode: ch.toUpperCase().charCodeAt(0), text: ch });
  live.send({ type: "key", event: "keyUp", key: ch, code, keyCode: ch.toUpperCase().charCodeAt(0) });
}
live.send({ type: "key", event: "rawKeyDown", key: "Backspace", code: "Backspace", keyCode: 8, commands: ["deleteBackward"] });
live.send({ type: "key", event: "keyUp", key: "Backspace", code: "Backspace", keyCode: 8 });
await sleep(400);
const typed = await evalPage("document.querySelector('#user').value");
check("keys reach the page, with ⌘A and Backspace as editing commands", typed === "xy", { value: typed });
await click("#thai");
await sleep(100);
live.send({ type: "compose", text: "ภา", selectionStart: 2, selectionEnd: 2 });
live.send({ type: "compose", text: "ภาษา", selectionStart: 4, selectionEnd: 4 });
live.send({ type: "text", text: "ภาษา" });
await sleep(400);
const composed = /** @type {string[]} */ (await evalPage("window.__events.map((e) => e.text)")).filter((t) => t.startsWith("compose thai"));
check("IME composition reaches the page", (await evalPage("document.querySelector('#thai').value")) === "ภาษา" && composed.includes("compose thai ภา"), { composed });
const wheelAt = await box("#hit");
live.send({ type: "mouse", event: "mouseMoved", ...wheelAt, button: "none", buttons: 0 });
live.send({ type: "mouse", event: "mouseWheel", ...wheelAt, deltaX: 0, deltaY: 120 });
await sleep(400);
check("the wheel reaches the page", (await evalPage("window.__wheel ?? 0")) > 0);
await evalPage(`(() => { const d = document.createElement("div"); d.style.cssText = "position:fixed;left:0;top:0;width:80px;height:80px"; document.body.append(d); const tick = (t) => { d.style.background = "hsl(" + (t / 3 % 360) + " 80% 50%)"; requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()`);
await sleep(500);
const n0 = live.frames.length;
await sleep(2000);
const fps = (live.frames.length - n0) / 2;
check("an animating page streams", fps >= 20, { fps });
live.ws.close();
live.proc.stdin?.end();
await new Promise((r) => live.proc.once("exit", r));
baton(env, "space", "1", "release");

// Screenshots are how an agent, and Claude Desktop, sees a page. Each kind gets 15 s: under emulation a
// capture that never came used to hang the run until its own limit.
const SHOTS = { plain: {}, fullPage: { fullPage: true }, element: { selector: "#hit" }, emulated: {} };
const shotOut = runScript(
  env,
  `const t = await taskSpace(1); const p = t.page("p1"); const out = {};
for (const [kind, opts] of Object.entries(${JSON.stringify(SHOTS)})) {
  if (kind === "emulated") await p.emulate({ device: "iphone-15" });
  const t0 = Date.now();
  try {
    await Promise.race([
      p.screenshot({ path: ${JSON.stringify(home)} + "/shot-" + kind + ".png", ...opts }),
      new Promise((_, no) => setTimeout(() => no(new Error("no screenshot in 15 s")), 15000)),
    ]);
    out[kind] = { ms: Date.now() - t0 };
  } catch (e) {
    out[kind] = { ms: Date.now() - t0, error: String(e.message ?? e).split("\\n")[0] };
  }
}
await p.resetEmulation();
console.log(JSON.stringify(out));`,
);
const shots = JSON.parse(shotOut.trim().split("\n").at(-1) ?? "{}");
/** Width and height from a PNG's IHDR. @param {string} file */
const pngSize = (file) => { const b = fs.readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
for (const kind of Object.keys(SHOTS)) {
  const file = path.join(home, `shot-${kind}.png`);
  const ok = !shots[kind]?.error && fs.existsSync(file) && fs.statSync(file).size > 1000;
  check(`an agent's ${kind} screenshot`, ok, { ...shots[kind], ...(ok ? pngSize(file) : {}) });
}

const pageCount = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((/** @type {any} */ t) => t.type === "page").length;
/** Each step opens one window in the agent Chrome. @param {string} name @param {string} code */
async function step(name, code) {
  const before = await pageCount();
  runScript(env, code);
  await sleep(800);
  const opened = (await pageCount()) - before;
  check(`${name} opens a window behind the user's apps`, opened === 1 && agentWindows.now() > 0 && front().pid !== chrome, { opened, windows: agentWindows.now() });
}
await step("newPage", `const t = await taskSpace(1); const p = await t.newPage(); await p.goto("${FIXTURES}/page2.html");`);
await step("a target=_blank popup", `const t = await taskSpace(1); await t.page("p1").click("#blank");`);
await step("a window.open() popup", `const t = await taskSpace(1); await t.page("p1").click("#popup");`);
await step("a second taskSpace", `const t = await taskSpace("windows-two"); await t.page("p1").goto("${FIXTURES}/page2.html");`);

/** When the agent Chrome was in front because the script asked for it: Show window. @type {[number, number][]} */
const shownSpans = [];
/**
 * Show window: the agent Chrome comes in front and the watcher does not hand that on to the stand-in.
 * The user is at the machine and may switch apps meanwhile, so this reads the activations, not the front.
 */
async function show() {
  const from = Date.now();
  baton(env, "space", "1", "show");
  await sleep(1500);
  const after = events.filter((e) => e.ms >= from && e.event === "activate");
  return { from, ok: after.some((e) => e.pid === chrome) && !after.some((e) => e.pid === usersChrome.pid) && fs.existsSync(path.join(home, "raised")) };
}
const shown = await show();
check("Show window brings the agent Chrome in front, and the watcher leaves it there", shown.ok);
await bringToFront(usersChrome.pid);
shownSpans.push([shown.from, Date.now()]);

// macOS refuses an activation Chrome makes by itself until Chrome has been in front once, so runs before
// Show window cannot show one. These are shaped like the benchmark runs that reported one, the last
// after finish(), so it opens a new window.
const runsFrom = Date.now();
for (const finish of [false, false, true, false]) {
  runScript(
    env,
    `const t = await taskSpace("after-show"); const p = t.page("p1"); await p.goto("${FIXTURES}/form.html"); await p.waitForLoadState();
await p.waitForTimeout(500); await p.snapshot(); await p.click("#user"); await p.fill("#user", "somchai"); await p.innerText("header");
await p.click("#hit");${finish ? " await t.finish();" : ""}`,
  );
}
const runActivations = events.filter((e) => e.ms >= runsFrom && e.event === "activate" && e.pid === chrome);
check("after Show window, ordinary runs never activate the agent Chrome", runActivations.length === 0, { runs: 4, runActivations });

if (SCRATCH_APP) {
  fs.mkdirSync(path.join(home, "imported"), { recursive: true });
  fs.writeFileSync(path.join(home, "imported", "import.json"), "{}");
  const appdo = tool("appdo");
  // The agent's window opens while the user watches Baton (the incident), or the agent Chrome was in
  // front just before Baton (after Show window).
  /**
   * One press on a fresh scratch Baton. It happens only while the app the user was last in is one this
   * script started, so the scratch Baton can only hand the front to the stand-in; otherwise the attempt
   * is dropped and made again. @param {"cmdh" | "close"} how @param {"agent working" | "after Show window"} before
   */
  async function press(how, before) {
    const caseStart = Date.now();
    batonApp = spawn(path.join(SCRATCH_APP, "Contents/MacOS/baton"), [], { env: { ...env, BATON_NODE: process.execPath, BATON_CLI: BATON, BATON_DEV_OPEN_WINDOW: "" }, stdio: "ignore" });
    const batonPid = /** @type {number} */ (batonApp.pid);
    ours.add(batonPid);
    try {
      await sleep(3000);
      await bringToFront(usersChrome.pid);
      if (before === "after Show window") {
        const again = await show();
        if (!again.ok) return { interfered: "Show window" };
        shownSpans.push([again.from, Date.now()]);
      }
      const inBaton = await bringToFront(batonPid);
      if (before === "agent working") runScript(env, `const t = await taskSpace(1); const p = await t.newPage(); await p.goto("${FIXTURES}/page2.html");`);
      await sleep(500);
      const userWasIn = events.filter((e) => (e.event === "activate" || e.event === "front") && e.pid !== batonPid && e.pid !== chrome).at(-1)?.pid;
      if (!inBaton || front().pid !== batonPid || !ours.has(userWasIn)) return { interfered: "the user switched apps" };
      const pressed = Date.now();
      execFileSync(appdo, [String(batonPid), how]);
      /** @type {number[]} */
      const after = [];
      for (let i = 0; i < 20; i++) {
        await sleep(100);
        after.push(front().pid);
      }
      const agentActivations = events.filter((e) => e.ms >= pressed && e.event === "activate" && e.pid === chrome).length;
      return {
        ok: !after.includes(chrome) && agentActivations === 0 && after.find((p) => p !== batonPid) === userWasIn,
        agentSamples: after.filter((p) => p === chrome).length,
        of: after.length,
        agentActivations,
        fronts: [...new Set(after)],
        order: events.filter((e) => e.ms >= caseStart && e.event !== "deactivate").map((e) => `${e.ms - pressed} ${e.event} ${e.pid === chrome ? "agent" : e.pid === usersChrome.pid ? "stand-in" : e.pid === batonPid ? "baton" : e.pid}`),
      };
    } finally {
      batonApp.kill();
      await new Promise((r) => batonApp?.once("exit", r));
      batonApp = undefined;
      await bringToFront(usersChrome.pid);
    }
  }
  // The agent's window opens while the user watches Baton (the incident), or the agent Chrome was in
  // front just before Baton (after Show window).
  for (const [how, before] of /** @type {const} */ ([["cmdh", "agent working"], ["close", "agent working"], ["cmdh", "after Show window"], ["close", "after Show window"]])) {
    /** @type {any} */
    let result = { interfered: "not run" };
    const dropped = [];
    for (let attempt = 0; attempt < 4 && result.interfered; attempt++) {
      result = await press(how, before);
      if (result.interfered) dropped.push(result.interfered);
    }
    check(`${how === "cmdh" ? "⌘H on Baton" : "closing Baton's window"} (${before}) hands the front to the app the user was in, not the agent Chrome`, result.ok === true, { ...result, dropped });
  }
}

fs.writeFileSync(path.join(home, "events.json"), JSON.stringify({ chrome, standIn: usersChrome.pid, others: [...others], ours: [...ours], events }));
const samples = sampler.stop();
const inFront = samples.filter(([pid]) => pid === chrome).length;
/** @type {Record<string, number>} */
const apps = {};
for (const [pid, name] of samples) apps[`${name} (${pid})`] = (apps[`${name} (${pid})`] ?? 0) + 1;
const shownSamples = shownSpans.reduce((n, [a, b]) => n + Math.ceil((b - a) / 250), 0);
check("the agent Chrome was frontmost only while Show window had brought it in front", inFront <= shownSamples, { samples: samples.length, shownSamples, inFront, apps });
// The user's own click in their Baton reaches Chrome through the CLI a second or more later.
const unasked = events.filter((e) => e.event === "activate" && others.has(e.pid) && e.input >= 5);
check("no other Chrome on this Mac came in front while the user had not touched anything for 5 s", unasked.length === 0, { others: [...others], unasked });

const watcher = JSON.parse(fs.readFileSync(path.join(home, "redirect.json"), "utf8"));
const rss = Number(spawnSync("/bin/ps", ["-o", "rss=", "-p", String(watcher.pid)], { encoding: "utf8" }).stdout.trim() || 0);
check("one redirect-opens watcher for the agent Chrome", watcher.chrome === chrome && rss > 0, { watcherRssMB: Math.round(rss / 1024) });
check("the stand-in user's Chrome kept its window", usersWindows.now() > 0 && !usersWindows.changes.some(([, n]) => n === 0), { changes: usersWindows.changes.length });

agentWindows.stop();
usersWindows.stop();
stopBrowser(env);
otherWs.close();
quitChrome(otherPort, usersChrome.pid);
let watcherGone = false;
for (let i = 0; i < 30 && !watcherGone; i++) {
  await sleep(200);
  try {
    process.kill(watcher.pid, 0);
  } catch {
    watcherGone = true;
  }
}
check("the watcher exits with its Chrome", watcherGone);
server.kill();
const failed = rows.filter((r) => !r.ok);
console.log(JSON.stringify({ summary: `${rows.length - failed.length}/${rows.length} ok` }));
process.exit(failed.length ? 1 : 0);

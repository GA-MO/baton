// @ts-check
// A screenshot of a page whose window is minimized (Browser.setWindowBounds windowState "minimized"):
// plain, full page, of an element and under emulate(), each timed against the page unminimized before
// and after. Checks that the page's window stays minimized and off screen, the frontmost app never
// changes, the overlay stays out of the picture, and a second CDP client's screencast, as the removed
// live view ran on its own connection, still gets frames afterwards. macOS only.
// Prints one JSON line per check and exits 1 if any fails.
//   .claude/skills/verify/baton.sh e2e minimized
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { BATON, FIXTURES, baton, fixtureServer, frontmost, pngPixels, runScript, scratchEnv, sleep } from "./harness.js";

const { home, port, env } = scratchEnv();
const SCRATCH = path.dirname(home);
const RASTER_NOISE = 16;
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const info = (/** @type {string} */ name, extra = {}) => console.log(JSON.stringify({ name, info: true, ...extra }));

/** @param {string} code */
const jxa = (code) => execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); ${code}`], { encoding: "utf8" }).trim();
const front = () => Number(jxa(`$.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier`));
/** @param {number} pid */
const activate = (pid) => jxa(`$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(0)`);

/** @param {number} pid */
function onScreen(pid) {
  const bin = path.join(SCRATCH, "baton-winwatch");
  const src = fileURLToPath(new URL("winwatch.swift", import.meta.url));
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs) execFileSync("/usr/bin/swiftc", ["-O", "-o", bin, src]);
  const child = spawn(bin, [String(pid)], { stdio: ["ignore", "pipe", "ignore"] });
  process.on("exit", () => child.kill());
  /** @type {{ ms: number, ids: number[] }[]} */
  const seen = [];
  child.stdout.on("data", (d) => {
    for (const l of String(d).trim().split("\n")) {
      const [ms, , ids = ""] = l.split(" ");
      seen.push({ ms: Number(ms), ids: ids.split(",").filter(Boolean).map(Number) });
    }
  });
  return { seen, now: () => seen.at(-1)?.ids ?? [] };
}

/** @param {string} url */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
  let id = 0;
  /** @type {Map<number, (m: any) => void>} */
  const waiting = new Map();
  /** @type {((m: any) => void)[]} */
  const listeners = [];
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    if (m.id) waiting.get(m.id)?.(m), waiting.delete(m.id);
    else for (const l of listeners) l(m);
  });
  return {
    /** @param {string} method @param {object} [params] @returns {Promise<any>} */
    send: (method, params = {}) =>
      new Promise((r, j) => {
        waiting.set(++id, (m) => (m.error ? j(new Error(`${method}: ${m.error.message}`)) : r(m.result)));
        ws.send(JSON.stringify({ id, method, params }));
      }),
    /** @param {(m: any) => void} l */
    on: (l) => listeners.push(l),
    close: () => ws.close(),
  };
}

const SHOTS = { plain: {}, fullPage: { fullPage: true }, element: { selector: "#hit" } };
/** @param {string} tag @param {number} rounds */
function shots(tag, rounds) {
  const out = runScript(
    env,
    `const t = await taskSpace("min"); const p = t.page("p1"); const out = {};
const kinds = ${JSON.stringify(Object.entries(SHOTS))};
const shoot = async (kind, opts, i) => {
  const t0 = Date.now();
  try {
    await Promise.race([
      p.screenshot({ path: ${JSON.stringify(home)} + "/${tag}-" + kind + "-" + i + ".png", ...opts }),
      new Promise((_, no) => setTimeout(() => no(new Error("no screenshot in 15 s")), 15000)),
    ]);
    (out[kind] ??= []).push(Date.now() - t0);
  } catch (e) {
    (out[kind] ??= []).push({ ms: Date.now() - t0, error: String(e.message ?? e).split("\\n")[0] });
  }
};
for (let i = 0; i < ${rounds}; i++) for (const [kind, opts] of kinds) if (!out[kind]?.some((x) => x.error)) await shoot(kind, opts, i);
await p.emulate({ width: 600, height: 500 });
for (let i = 0; i < ${rounds}; i++) if (!out.emulated?.some((x) => x.error)) await shoot("emulated", {}, i);
await p.resetEmulation();
console.log(JSON.stringify(out));`,
  );
  return /** @type {Record<string, (number | { ms: number, error: string })[]>} */ (JSON.parse(out.trim().split("\n").at(-1) ?? "{}"));
}
/** runScript blocks this process, so the watchers' output waits in their pipes until it returns. */
const drainWatchers = () => sleep(800);
const median = (/** @type {number[]} */ xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const KINDS = [...Object.keys(SHOTS), "emulated"];

const server = await fixtureServer();
process.on("exit", () => {
  spawnSync(process.execPath, [BATON, "stop"], { env });
  server.kill();
});
for (const sig of /** @type {const} */ (["SIGINT", "SIGTERM"])) process.on(sig, () => process.exit(2));

const user = front();
info("chrome", { version: execFileSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--version"], { encoding: "utf8" }).trim(), macos: execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim() });
runScript(env, `const t = await taskSpace("min"); await t.page("p1").goto("${FIXTURES}/form.html");`);
const chrome = baton(env, "status").browser.pid;
if (user === chrome) throw new Error("the agent Chrome is frontmost; bring another app to the front and run again");
const windows = onScreen(chrome);
await sleep(1000);
const [pageWindow] = windows.now();

const normal = shots("normal", 5);
for (const kind of KINDS) info(`unminimized ${kind} screenshot ms`, { ms: normal[kind] });

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = list.find((/** @type {any} */ t) => t.type === "page" && t.url.startsWith(`${FIXTURES}/form.html`));
const browser = await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
const windowState = async () => (await browser.send("Browser.getWindowForTarget", { targetId: target.id })).bounds.windowState;

const live = await connect(target.webSocketDebuggerUrl);
/** @type {number[]} */
const frames = [];
live.on((m) => {
  if (m.method !== "Page.screencastFrame") return;
  frames.push(Date.now());
  live.send("Page.screencastFrameAck", { sessionId: m.params.sessionId }).catch(() => {});
});
await live.send("Page.enable");
await live.send("Page.startScreencast", { format: "jpeg", quality: 80 });
async function frameAfterChange(ms = 3000) {
  const t0 = Date.now();
  await live.send("Runtime.evaluate", { expression: `document.querySelector("#spin").style.background = "#" + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")` });
  for (let i = 0; i < ms / 100 && !frames.some((f) => f > t0); i++) await sleep(100);
  await live.send("Runtime.evaluate", { expression: `document.querySelector("#spin").style.background = ""` });
  const got = frames.find((f) => f > t0);
  return got ? got - t0 : null;
}
check("the stand-in live view gets a frame for a change while the window is on screen", (await frameAfterChange()) !== null);
await sleep(1000);

const { windowId } = await browser.send("Browser.getWindowForTarget", { targetId: target.id });
await browser.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
await sleep(1500);
check("the window is minimized and off screen", (await windowState()) === "minimized" && pageWindow > 0 && !windows.now().includes(pageWindow), { pageWindow, onScreen: windows.now() });
const frontMinimized = front();
const framesBefore = frames.length;
const seenBefore = windows.seen.length;
const sampler = frontmost(SCRATCH);

const shotsStart = Date.now();
const minimized = shots("minimized", 3);
const shotsEnd = Date.now();
await drainWatchers();
for (const kind of KINDS) {
  const r = minimized[kind] ?? [];
  const ms = r.flatMap((x) => (typeof x === "number" ? [x] : []));
  check(`a ${kind} screenshot of the minimized page returns`, ms.length === r.length && r.length > 0, { ms: r });
}
const fronts = sampler.stop().map(([pid]) => pid);
const shown = windows.seen.slice(seenBefore).filter((w) => w.ids.includes(pageWindow));
check("the window stayed minimized and off screen through the screenshots", (await windowState()) === "minimized" && shown.length === 0 && !windows.now().includes(pageWindow), { shotsStart, shotsEnd, shown });
check("the agent Chrome never took the front during the screenshots", fronts.length > 0 && !fronts.includes(chrome), { samples: fronts.length, frontmost: [...new Set(fronts)] });
info("frames the stand-in got while minimized, during the screenshots", { frames: frames.length - framesBefore });

/** @param {string} a @param {string} b */
function differing(a, b) {
  const [x, y] = [a, b].map((f) => pngPixels(fs.readFileSync(f).toString("base64")));
  if (x.length !== y.length) return null;
  const bpp = fs.readFileSync(a)[25] === 6 ? 4 : 3;
  let n = 0;
  for (let i = 0; i < x.length; i += bpp) if (Math.max(...[0, 1, 2].map((c) => Math.abs(x[i + c] - y[i + c]))) > RASTER_NOISE) n++;
  return n;
}
for (const kind of KINDS) {
  const b = path.join(home, `minimized-${kind}-0.png`);
  if (fs.existsSync(b)) {
    const n = differing(path.join(home, `normal-${kind}-0.png`), b);
    check(`the minimized ${kind} screenshot shows the page alone, as the unminimized one does`, n === 0, { differingPixels: n, minimized: b });
  }
}

await browser.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
await sleep(1500);
const tookFront = front() === chrome;
if (tookFront) activate(frontMinimized);
info("restoring the window took the front", { tookFront });
check("after the run's screenshots and a restore, the stand-in live view still gets a frame for a change", (await frameAfterChange()) !== null);

const after = shots("after", 5);
for (const kind of KINDS) info(`unminimized ${kind} screenshot ms, after`, { ms: after[kind] });
const medians = Object.fromEntries(KINDS.map((k) => [k, [normal[k], after[k]].map((r) => median((r ?? []).flatMap((x) => (typeof x === "number" ? [x] : []))))]));
info("unminimized medians, before and after the minimized round", medians);

await live.send("Page.stopScreencast");
check("control: the stand-in gets no frame once its own screencast stops", (await frameAfterChange(1500)) === null);
live.close();
browser.close();

const failed = rows.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: rows.length - failed, failed }));
process.exit(failed ? 1 : 0);

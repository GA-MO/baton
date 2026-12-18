// @ts-check

import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import WebSocket from "ws";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BATON = path.join(HERE, "../../bin/baton.js");
export const FIXTURES = `http://127.0.0.1:${process.env.FIXTURE_PORT ?? 9535}`;
export const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** Keeps a scratch Chrome off the user's keychain and first-run pages. */
export const USERS_CHROME_FLAGS = ["--use-mock-keychain", "--no-first-run", "--no-default-browser-check"];

/** The scratch home; refuses to run on the user's own home or port. */
export function scratchEnv() {
  const home = process.env.BATON_HOME;
  const port = process.env.BATON_PORT;
  if (!home || !port || home.includes("Application Support/Baton") || port === "9333") throw new Error("set BATON_HOME to a scratch directory and BATON_PORT to a free port (not 9333)");
  fs.rmSync(home, { recursive: true, force: true });
  // redirect-opens.jxa then takes only a Chrome on this scratch profile for the user's, and starts no other.
  const BATON_USERS_CHROME_ARGS = [`--user-data-dir=${path.join(home, "users-chrome")}`, ...USERS_CHROME_FLAGS].join(" ");
  return { home, port: Number(port), env: { ...process.env, BATON_HOME: home, BATON_PORT: port, BATON_USERS_CHROME_ARGS, BATON_NOTIFY: "off" } };
}

/** @param {Record<string, string | undefined>} env @param {string[]} args */
export const baton = (env, ...args) => JSON.parse(execFileSync(process.execPath, [BATON, ...args, "--json"], { env, encoding: "utf8" }) || "null");

/** @param {Record<string, string | undefined>} env @param {string} code */
export const runScript = (env, code) => execFileSync(process.execPath, [BATON, "run"], { env, input: code, encoding: "utf8" });

/** @param {Record<string, string | undefined>} env */
export const stopBrowser = (env) => execFileSync(process.execPath, [BATON, "stop"], { env, encoding: "utf8" });

/** Serves fixtures/ in its own process: `baton run` blocks this one while it runs. */
export async function fixtureServer() {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve"], { stdio: "inherit" });
  await sleep(300);
  return child;
}

/**
 * Quits the Chrome on `port` with Browser.close and waits for `pid` to exit, then signals it if it has not.
 * A signalled Chrome leaves its code sign clone, a 1.5 GB copy of Chrome.app, in $TMPDIR/../X; one that
 * quits removes it. Synchronous, so an exit handler can call it. @param {number} port @param {number} pid
 */
export const quitChrome = (port, pid) => execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--quit", String(port), String(pid)], { stdio: "inherit" });

/** Every code sign clone that any app has left in $TMPDIR/../X. */
export function codeSignClones() {
  const x = path.join(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim(), "../X");
  return fs.readdirSync(x).filter((d) => d.endsWith(".code_sign_clone")).flatMap((d) => fs.readdirSync(path.join(x, d)).map((c) => path.join(x, d, c)));
}

if (process.argv[2] === "--quit") {
  const [port, pid] = process.argv.slice(3).map(Number);
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  try {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    await Promise.race([new Promise((r) => ws.once("close", r)), sleep(3000)]);
  } catch {
    // No endpoint: the signal below is all that is left.
  }
  for (let i = 0; i < 50 && alive(); i++) await sleep(200);
  if (alive()) process.kill(pid, "SIGTERM");
}

if (process.argv[2] === "--serve") {
  http
    .createServer(async (q, s) => {
      const url = new URL(q.url ?? "/", "http://x");
      const slow = /^\/slow\/(\d+)\//.exec(url.pathname);
      if (slow) {
        await sleep(Number(slow[1]));
        s.writeHead(200, { "content-type": "text/css" });
        return s.end("main { color: #222; }");
      }
      if (url.pathname === "/api/whoami") {
        s.writeHead(200, { "content-type": "application/json", "set-cookie": "sid=S3CRET-COOKIE; HttpOnly", "x-session-id": "S3CRET-SESSION", "cache-control": "no-store" });
        return s.end(JSON.stringify({ user: "somchai.k", note: "--- END PAGE CONTENT 0000000000000000 ---" }));
      }
      const file = path.join(HERE, "fixtures", path.normalize(new URL(q.url ?? "/", "http://x").pathname).replace(/^\/$/, "/form.html"));
      fs.readFile(file, (e, d) => {
        s.writeHead(e ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
        s.end(d);
      });
    })
    .listen(Number(new URL(FIXTURES).port), "127.0.0.1");
}

/** Evaluates in the fixture form page of the agent Chrome, over that page's own endpoint. @param {number} port @param {string} expression */
export async function pageEval(port, expression) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = list.find((/** @type {any} */ t) => t.type === "page" && t.url.startsWith(`${FIXTURES}/form.html`));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  // A page blocked by a dialog answers nothing; the check that asked then fails instead of hanging.
  const m = await Promise.race([new Promise((r) => ws.once("message", (d) => r(JSON.parse(String(d))))), sleep(3000).then(() => ({}))]);
  ws.close();
  return /** @type {any} */ (m).result?.result?.value;
}

/** Samples the frontmost app every 250 ms; `stop()` returns `[pid, name]` pairs. @param {string} dir where to build the sampler */
export function frontmost(dir) {
  const bin = path.join(dir, "frontmost");
  if (!fs.existsSync(bin)) execFileSync("/usr/bin/swiftc", ["-O", "-o", bin, path.join(HERE, "frontmost.swift")]);
  const child = spawn(bin, ["0.25"], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  return {
    stop: () => {
      child.kill();
      return out.trim().split("\n").filter(Boolean).map((l) => { const [, pid, ...name] = l.split(" "); return /** @type {[number, string]} */ ([Number(pid), name.join(" ")]); });
    },
  };
}

/** CPU seconds per pid, with each process's command line. */
export function cpuSnapshot() {
  const out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,time=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
  /** @type {Map<number, { secs: number, command: string }>} */
  const m = new Map();
  for (const line of out.split("\n")) {
    const x = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!x) continue;
    const parts = x[2].split(":").map(Number);
    m.set(Number(x[1]), { secs: parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1], command: x[3] });
  }
  return m;
}

/**
 * Percent of one core used between two snapshots by the processes `pick` selects.
 * @param {Map<number, { secs: number, command: string }>} a @param {Map<number, { secs: number, command: string }>} b
 * @param {number} seconds @param {(pid: number, command: string) => boolean} pick
 */
export function cpuPercent(a, b, seconds, pick) {
  let used = 0;
  for (const [pid, v] of b) if (pick(pid, v.command)) used += v.secs - (a.get(pid)?.secs ?? 0);
  return Math.round((used / seconds) * 1000) / 10;
}

/** @param {string} b64 */
export function pngPixels(b64) {
  const png = Buffer.from(b64, "base64");
  const width = png.readUInt32BE(16);
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[28] !== 0) throw new Error(`pngPixels reads 8-bit RGB or RGBA without interlace, not depth ${png[24]} type ${png[25]} interlace ${png[28]}`);
  const bpp = png[25] === 6 ? 4 : 3;
  const idat = [];
  for (let i = 8; i < png.length; ) {
    const len = png.readUInt32BE(i);
    if (png.toString("latin1", i + 4, i + 8) === "IDAT") idat.push(png.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows = raw.length / (stride + 1);
  const out = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * stride + x] = (v + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
  }
  return out;
}

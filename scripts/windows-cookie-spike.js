// Chrome on Windows encrypts cookies with a key kept in each profile's Local State
// (v10, wrapped by DPAPI) and, since Chrome 127, a second key only Chrome's elevation service
// unwraps (v20, App-Bound Encryption).

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const out = path.resolve(process.argv[2] ?? "evidence/cookie-spike.json");
const HOST = "example.test";
const token = `t${Date.now().toString(36)}`;
const chrome = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
  .filter(Boolean)
  .map((dir) => path.join(dir, "Google", "Chrome", "Application", "chrome.exe"))
  .find((f) => fs.existsSync(f));
if (!chrome) throw new Error("no chrome.exe in Program Files or the local app data");
const defaultDir = path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "User Data");

const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ path: req.url, cookie: req.headers.cookie ?? null });
  if (req.url === "/set") res.setHeader("Set-Cookie", `spike=${token}; Max-Age=31536000; Path=/; HttpOnly`);
  if (req.url === "/own") res.setHeader("Set-Cookie", `own=${token}; Max-Age=31536000; Path=/`);
  res.setHeader("Content-Type", "text/html");
  res.end(`<title>${req.url}</title><p>${req.url}`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const resolver = `--host-resolver-rules=MAP ${HOST} 127.0.0.1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, ms, test) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await test();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

const alive = (pid) => spawnSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" }).stdout.includes(String(pid));

async function quit(pid) {
  spawnSync("taskkill.exe", ["/PID", String(pid), "/T"], { stdio: "ignore" });
  try {
    await until(`chrome ${pid} exit`, 20_000, () => !alive(pid));
    return "closed";
  } catch {
    spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    await until(`chrome ${pid} forced exit`, 10_000, () => !alive(pid));
    return "forced";
  }
}

function chromeVersion() {
  const dir = path.dirname(chrome);
  return fs.readdirSync(dir).find((n) => /^\d+\.\d+\.\d+\.\d+$/.test(n)) ?? "unknown";
}

function cookieRows(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT host_key, name, substr(encrypted_value, 1, 3) AS prefix, length(encrypted_value) AS bytes, length(value) AS plain FROM cookies WHERE host_key LIKE ?")
      .all(`%${HOST}`)
      .map((r) => ({ host: r.host_key, name: r.name, prefix: r.bytes ? Buffer.from(r.prefix).toString("latin1") : "plain", bytes: r.bytes, plain: r.plain }));
  } finally {
    db.close();
  }
}

async function cdp(port) {
  const version = await until("debugging port", 30_000, async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch {
      return undefined;
    }
  });
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  return { version: version.Browser, send, close: () => ws.close() };
}

async function tryVariant(name, sourceCookies, sourceKeys, keys) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `baton-spike-${name}-`));
  const cookiesAt = path.join(dir, "Default", "Network", "Cookies");
  fs.mkdirSync(path.dirname(cookiesAt), { recursive: true });
  fs.copyFileSync(sourceCookies, cookiesAt);
  const os_crypt = Object.fromEntries(keys.filter((k) => sourceKeys[k]).map((k) => [k, sourceKeys[k]]));
  if (keys.length) fs.writeFileSync(path.join(dir, "Local State"), JSON.stringify({ os_crypt }));
  const debugPort = 9400 + Math.floor(Math.random() * 400);
  const child = spawn(chrome, [`--user-data-dir=${dir}`, `--remote-debugging-port=${debugPort}`, "--no-first-run", "--no-default-browser-check", resolver, "about:blank"], { detached: true, stdio: "ignore" });
  child.unref();
  const result = { variant: name, keysCopied: Object.keys(os_crypt), cookieSeen: false, valueMatches: false, serverGotCookie: false, rowsAfter: null, error: null };
  try {
    const c = await cdp(debugPort);
    const { cookies } = await c.send("Storage.getCookies");
    const mine = cookies.find((k) => k.name === "spike" && k.domain.endsWith(HOST));
    result.cookieSeen = Boolean(mine);
    result.valueMatches = mine?.value === token;
    const before = seen.length;
    await c.send("Target.createTarget", { url: `http://${HOST}:${port}/read` });
    const hit = await until("the /read request", 15_000, () => seen.slice(before).find((s) => s.path === "/read"));
    result.serverGotCookie = hit.cookie?.includes(`spike=${token}`) ?? false;
    const own = seen.length;
    await c.send("Target.createTarget", { url: `http://${HOST}:${port}/own` });
    await until("the /own request", 15_000, () => seen.slice(own).find((s) => s.path === "/own"));
    await sleep(500);
    await c.send("Browser.close").catch(() => {});
    c.close();
  } catch (e) {
    result.error = String(e?.message ?? e);
  }
  await quit(child.pid).catch(() => {});
  try {
    result.rowsAfter = cookieRows(cookiesAt);
  } catch (e) {
    result.rowsAfter = `unreadable: ${e.message}`;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

const report = { chrome, chromeVersion: chromeVersion(), windows: os.release(), defaultDir, token: "(random per run)" };
try {
  const user = spawn(chrome, ["--no-first-run", "--no-default-browser-check", resolver, `http://${HOST}:${port}/set`], { detached: true, stdio: "ignore" });
  user.unref();
  await until("the /set request from the user's Chrome", 60_000, () => seen.find((s) => s.path === "/set"));
  // Chrome commits its cookie store every 30 s, and a Chrome without a window to close is ended by force.
  await sleep(35_000);
  const cookiesFile = path.join(defaultDir, "Default", "Network", "Cookies");
  const legacyFile = path.join(defaultDir, "Default", "Cookies");
  const live = fs.existsSync(cookiesFile) ? cookiesFile : legacyFile;
  try {
    fs.copyFileSync(live, path.join(os.tmpdir(), "baton-spike-live-copy"));
    report.copyWhileChromeRuns = "copied";
  } catch (e) {
    report.copyWhileChromeRuns = `${e.code}: ${e.message}`;
  }
  report.userChromeQuit = await quit(user.pid);
  report.cookiesFile = live;
  const localState = JSON.parse(fs.readFileSync(path.join(defaultDir, "Local State"), "utf8"));
  const sourceKeys = localState.os_crypt ?? {};
  report.localStateKeys = Object.keys(sourceKeys);
  const snapshot = path.join(os.tmpdir(), "baton-spike-source-cookies");
  const db = new DatabaseSync(live, { readOnly: true });
  await backup(db, snapshot);
  db.close();
  report.sourceRows = cookieRows(snapshot);
  report.variants = [];
  for (const [name, keys] of [
    ["cookies-only", []],
    ["v10-key", ["encrypted_key"]],
    ["both-keys", ["encrypted_key", "app_bound_encrypted_key"]],
  ])
    report.variants.push(await tryVariant(name, snapshot, sourceKeys, keys));
} catch (e) {
  report.error = String(e?.stack ?? e);
}
server.close();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
const readable = report.variants?.filter((v) => v.serverGotCookie).map((v) => v.variant) ?? [];
console.log(`\nChrome ${report.chromeVersion}: the source cookie is ${report.sourceRows?.map((r) => r.prefix).join(", ") || "missing"}; another profile reads it with ${readable.join(", ") || "no variant"}.`);
process.exit(report.error ? 1 : 0);

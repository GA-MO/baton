// @ts-check
// `baton space <id> live` end to end against a real agent Chrome and the fixture pages, driven the way
// Baton's window drives it. Prints one JSON line per check and exits 1 if any fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9531 node test/e2e/live.js
import { spawn } from "node:child_process";
import path from "node:path";
import WebSocket from "ws";
import { BATON, FIXTURES, baton, fixtureServer, frontmost, liveClient, pageEval, runScript, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, port, env } = scratchEnv();
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const server = await fixtureServer();
runScript(env, `const t = await taskSpace("fixture"); const p = t.page("p1"); await p.goto("${FIXTURES}/form.html"); await p.fill("#user", "demo.agent", { label: "fill Username" });`);
const id = 1;
const evalPage = (/** @type {string} */ e) => pageEval(port, e);
const sampler = frontmost(path.dirname(home));

const live = await liveClient(env, id);
const { msgs, frames, send, waitFor } = live;
check("startup line", Number.isInteger(live.port) && /^[0-9a-f]{64}$/.test(live.token));

const refusedWith = (/** @type {string} */ url, /** @type {Record<string, string>} */ headers = {}) =>
  new Promise((r) => {
    const w = new WebSocket(url, { headers });
    w.on("open", () => (w.close(), r("open")));
    w.on("unexpected-response", (_, res) => r(res.statusCode));
    w.on("error", () => r("error"));
  });
check("a wrong token gets 403", (await refusedWith(`ws://127.0.0.1:${live.port}/?token=${"0".repeat(64)}`)) === 403);
check("a foreign Host gets 403", (await refusedWith(`ws://127.0.0.1:${live.port}/?token=${live.token}`, { Host: `evil.example:${live.port}` })) === 403);

const box = (/** @type {string} */ sel) => evalPage(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const click = async (/** @type {string} */ sel, button = "left") => {
  const { x, y } = await box(sel);
  send({ type: "mouse", event: "mouseMoved", x, y, button: "none", buttons: 0 });
  send({ type: "mouse", event: "mousePressed", x, y, button, buttons: button === "right" ? 2 : 1, clickCount: 1 });
  send({ type: "mouse", event: "mouseReleased", x, y, button, buttons: 0, clickCount: 1 });
};
const events = async () => /** @type {string[]} */ (await evalPage("window.__events.map((e) => e.text)"));

check("state on connect", (await waitFor((m) => m.type === "state"))?.control === null);
check("page on connect", (await waitFor((m) => m.type === "page"))?.label === "p1");

send({ type: "view", width: 1280, height: 768, dpr: 2 });
send({ type: "stream", on: true });
await sleep(1500);
const dims = await evalPage("({ iw: innerWidth, ih: innerHeight, ow: outerWidth, oh: outerHeight })");
check("the page's viewport is the view, through window bounds", dims.iw === 1280 && dims.ih === 768 && dims.ow >= dims.iw && dims.oh > dims.ih, dims);
const jpeg = frames.find((f) => f.meta.format === "jpeg");
const png = frames.find((f) => f.meta.sharp);
check("a JPEG frame, then a sharp PNG", Boolean(jpeg && png && png.at >= jpeg.at), { jpeg: jpeg?.meta, png: png?.meta });

const before = (await events()).length;
await click("#hit");
const refused = await waitFor((m) => m.type === "refused");
await sleep(300);
check("input is refused while the agent holds the space", refused?.reason === "agent" && (await events()).length === before);

baton(env, "space", String(id), "takeover");
check("state follows Take over", (await waitFor((m) => m.type === "state" && m.control === "user", 3000)) !== null);

/** @type {number[]} */
const toHandler = [];
/** @type {number[]} */
const toFrame = [];
for (let i = 0; i < 20; i++) {
  await sleep(450);
  const { x, y } = await box("#hit");
  const n = frames.length;
  const t0 = Date.now();
  send({ type: "mouse", event: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  send({ type: "mouse", event: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  for (let k = 0; k < 100 && frames.length === n; k++) await sleep(5);
  if (frames.length > n) toFrame.push(frames[n].at - t0);
  toHandler.push((await evalPage("window.__downAt")) - t0);
}
const pct = (/** @type {number[]} */ a, /** @type {number} */ q) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * q)];
check("clicks reach the page", toHandler.length === 20 && toHandler.every((v) => v >= 0 && v < 200), {
  toHandlerMs: { p50: pct(toHandler, 0.5), p90: pct(toHandler, 0.9) },
  toNextFrameMs: { p50: pct(toFrame, 0.5), p90: pct(toFrame, 0.9), n: toFrame.length },
});

await click("#user");
await sleep(100);
send({ type: "key", event: "rawKeyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] });
send({ type: "key", event: "keyUp", key: "a", code: "KeyA", keyCode: 65, modifiers: 4 });
for (const ch of "xyz") {
  const code = `Key${ch.toUpperCase()}`;
  send({ type: "key", event: "keyDown", key: ch, code, keyCode: ch.toUpperCase().charCodeAt(0), text: ch });
  send({ type: "key", event: "keyUp", key: ch, code, keyCode: ch.toUpperCase().charCodeAt(0) });
}
send({ type: "key", event: "rawKeyDown", key: "Backspace", code: "Backspace", keyCode: 8, commands: ["deleteBackward"] });
send({ type: "key", event: "keyUp", key: "Backspace", code: "Backspace", keyCode: 8 });
await sleep(300);
check("typing, with ⌘A and Backspace as macOS editing commands", (await evalPage("document.querySelector('#user').value")) === "xy");
check("the caret's box for the IME", Boolean((await waitFor((m) => m.type === "caret" && m.rect))?.rect.width > 0));

await click("#thai");
await sleep(100);
send({ type: "text", text: "สมชาย" });
send({ type: "compose", text: "ภา", selectionStart: 2, selectionEnd: 2 });
send({ type: "compose", text: "ภาษา", selectionStart: 4, selectionEnd: 4 });
send({ type: "text", text: "ภาษา" });
await sleep(300);
check("Thai text and IME composition", (await evalPage("document.querySelector('#thai').value")) === "สมชายภาษา", { composed: (await events()).filter((e) => e.startsWith("compose")) });

const hit = await box("#hit");
send({ type: "mouse", event: "mouseMoved", ...hit, button: "none", buttons: 0 });
check("the pointer's shape", (await waitFor((m) => m.type === "pointer" && m.cursor === "pointer")) !== null);
send({ type: "mouse", event: "mouseWheel", ...hit, deltaX: 0, deltaY: 120 });
await sleep(300);
check("the wheel", (await evalPage("window.__wheel ?? 0")) > 0);

msgs.length = 0;
await click("#branch");
const sel = await waitFor((m) => m.type === "select");
check("a select opens in Baton, not Chrome", sel?.options?.length === 4 && sel.options[3].disabled === true);
send({ type: "select", id: sel?.id, index: 2 });
await sleep(300);
check("picking an option fires change", (await events()).includes("branch=Phuket"));

await click("#blank", "right");
check("the context menu opens in Baton", (await waitFor((m) => m.type === "contextmenu"))?.link === `${FIXTURES}/page2.html`);

await click("#ask");
const dlg = await waitFor((m) => m.type === "dialog");
check("confirm() shows as Baton's dialog", dlg?.dialog === "confirm" && dlg.message === "Delete the draft?");
send({ type: "dialog", id: dlg?.id, accept: true });
await sleep(300);
check("the answer reaches the page", (await events()).includes("confirm=true") && Boolean(await waitFor((m) => m.type === "dialog-closed")));

await click("#file");
const chooser = await waitFor((m) => m.type === "file-chooser");
check("the file chooser is intercepted", chooser?.multiple === false);
send({ type: "files", id: chooser?.id, paths: [path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "page2.html")] });
await sleep(400);
check("the chosen file is set", (await events()).includes("file=page2.html"));

msgs.length = 0;
await click("#blank");
check("a link with a target opens in a background window the view follows", Boolean(await waitFor((m) => m.type === "page" && m.url.includes("page2.html"))));
const p1 = baton(env, "status").spaces[0].pages[0].targetId;
send({ type: "follow", targetId: p1 });
await sleep(800);
msgs.length = 0;
await click("#popup");
check("window.open() is followed", Boolean(await waitFor((m) => m.type === "popup")));
msgs.length = 0;
send({ type: "follow", targetId: p1 });
check("the user can switch back to p1 right after a popup took the view", Boolean(await waitFor((m) => m.type === "page" && m.label === "p1")));
await sleep(500);

baton(env, "space", String(id), "release");
await waitFor((m) => m.type === "state" && m.control === null, 3000);
msgs.length = 0;
const n0 = (await events()).length;
await click("#hit");
await sleep(300);
check("input is refused again after Return to agent", (await waitFor((m) => m.type === "refused")) !== null && (await events()).length === n0);

// What the window does when the user clicks the page while the agent types: it holds the click and the
// keys, runs Take over, then sends them. The agent's `type` in flight must not land in the user's field.
await evalPage("document.querySelector('#otp').value = ''");
const typist = spawn(process.execPath, [BATON, "run"], { env, stdio: ["pipe", "ignore", "ignore"] });
typist.stdin.end(`const t = await taskSpace(${id}); const p = t.page("p1"); for (let i = 0; i < 20; i++) { await p.click("#user", { label: "focus" }); await p.keyboard.type("abcdefghij", { delay: 80 }); }`);
await sleep(1500);
baton(env, "space", String(id), "takeover");
await click("#otp");
for (const ch of "12345") {
  send({ type: "key", event: "keyDown", key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch });
  send({ type: "key", event: "keyUp", key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0) });
}
const typistCode = await new Promise((r) => typist.once("exit", r));
await sleep(400);
const otp = await evalPage("document.querySelector('#otp').value");
check("the first keys after a take-over arrive intact while the agent was typing", otp === "12345" && typistCode !== 0, { otp, typistCode });
baton(env, "space", String(id), "release");
await waitFor((m) => m.type === "state" && m.control === null && m.agentAttached === false, 3000);

msgs.length = 0;
const helper = spawn(process.execPath, [BATON, "run"], { env, stdio: ["pipe", "pipe", "inherit"] });
helper.stdin.end(`const t = await taskSpace(${id}); console.log(JSON.stringify(await t.requestHelp("Enter the 6-digit code, then return to me.", { timeout: 30000 })));`);
const help = await waitFor((m) => m.type === "state" && m.control === "user" && m.helpReason, 8000);
check("a help request reaches the view with its reason", help?.helpReason === "Enter the 6-digit code, then return to me." && help.agentAttached === true);
await click("#ask");
const helpDialog = await waitFor((m) => m.type === "dialog");
check("while a run waits for help, it passes the page's dialog to Baton", helpDialog?.dialog === "confirm");
send({ type: "dialog", id: helpDialog?.id, accept: false });
await sleep(300);
check("the user's answer reaches the page", (await events()).includes("confirm=false"));
baton(env, "space", String(id), "release");
const helped = await new Promise((r) => {
  let out = "";
  helper.stdout.on("data", (d) => (out += d));
  helper.once("exit", (code) => r({ code, out }));
});
check("the run resumes after Return to agent", /** @type {any} */ (helped).code === 0 && /"resumed":"user"/.test(/** @type {any} */ (helped).out));

const runOut = runScript(env, `const t = await taskSpace(${id}); const p = t.page("p1"); const r = await p.click("#ask", { label: "ask" }); if (r.dialog) await p.acceptDialog(); console.log(JSON.stringify(r.dialog ?? null)); console.log(JSON.stringify((await p.evaluate(() => window.__events.map((e) => e.text))).slice(-2)));`);
check("a run attached after the view answers its own dialog", /"type":"confirm"/.test(runOut) && /confirm=true/.test(runOut));

live.ws.close();
live.proc.stdin?.end();
check("the live process exits when stdin closes", (await new Promise((r) => live.proc.once("exit", r))) === 0);
const restored = await evalPage("({ iw: innerWidth, ih: innerHeight })");
check("the window gets its size back", restored.iw === 1280 && restored.ih !== 768, restored);

const chrome = baton(env, "status").browser.pid;
const samples = sampler.stop();
/** @type {Record<string, number>} */
const apps = {};
for (const [pid, name] of samples) apps[`${name} (${pid})`] = (apps[`${name} (${pid})`] ?? 0) + 1;
check("the agent Chrome was never frontmost", !samples.some(([pid]) => pid === chrome), { samples: samples.length, apps });

stopBrowser(env);
server.kill();
const failed = rows.filter((r) => !r.ok);
console.log(JSON.stringify({ summary: `${rows.length - failed.length}/${rows.length} ok` }));
process.exit(failed.length ? 1 : 0);

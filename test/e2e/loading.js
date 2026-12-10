// @ts-check
// A page whose next document never arrives, end to end against a real agent Chrome: a click on a link
// to a server that accepts the connection and never answers. Chrome then holds every command for the
// page until the new document commits, so the action must say the page is loading within its timeout,
// later calls in the run must not wait forever, and the next run must still connect and read the page.
// An iframe that never loads must not count as the page loading.
import { execFileSync, spawn } from "node:child_process";
import { readActions } from "../../src/actions.js";
import { paths } from "../../src/store.js";
import { BATON, FIXTURES, baton, fixtureServer, runScript, scratchEnv, stopBrowser } from "./harness.js";

const { env, home } = scratchEnv();
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const server = await fixtureServer();
const neverAnswers = spawn(process.execPath, ["-e", 'require("http").createServer(() => {}).listen(0, "127.0.0.1", function () { console.log(this.address().port); })'], { stdio: ["ignore", "pipe", "inherit"] });
const neverAnswersPort = Number(await new Promise((ok) => neverAnswers.stdout?.once("data", (d) => ok(String(d).trim()))));
const NEVER = `http://127.0.0.1:${neverAnswersPort}/never`;
const slow = spawn(process.execPath, ["-e", 'require("http").createServer((q, r) => setTimeout(() => r.end("<title>slow</title><h1>Slow page</h1>"), 4000)).listen(0, "127.0.0.1", function () { console.log(this.address().port); })'], { stdio: ["ignore", "pipe", "inherit"] });
const SLOW = `http://127.0.0.1:${Number(await new Promise((ok) => slow.stdout?.once("data", (d) => ok(String(d).trim()))))}/slow`;
const RUN_LIMIT_MS = 40_000;

/** @param {string} body */
function step(body) {
  const t0 = Date.now();
  try {
    const out = execFileSync(process.execPath, [BATON, "run", "--timeout", String(RUN_LIMIT_MS)], {
      env,
      input: `const t = await taskSpace(1); const p = t.page("p1"); const out = {};\n${body}\nconsole.log(JSON.stringify(out));`,
      encoding: "utf8",
      stdio: "pipe",
    });
    const lines = out.trim().split("\n");
    return { ...JSON.parse(lines.at(-1) ?? "null"), notes: lines.slice(0, -1), runMs: Date.now() - t0, status: 0 };
  } catch (e) {
    const err = /** @type {{ status: number, stderr: string }} */ (e);
    return { status: err.status, stderr: err.stderr.trim(), runMs: Date.now() - t0 };
  }
}
const attempt = (/** @type {string} */ call, /** @type {string} */ key = "receipt") =>
  `{ const t0 = Date.now(); try { out.${key} = await ${call}; } catch (e) { out.${key} = { code: e.code, error: e.message }; } out.${key}Ms = Date.now() - t0; }`;
const linkTo = (/** @type {string} */ url) => `await p.goto("${FIXTURES}/page2.html"); await p.evaluate((u) => document.body.insertAdjacentHTML("beforeend", \`<a id="go" href="\${u}">Next</a>\`), "${url}");`;

try {
  runScript(env, `const t = await taskSpace("loading"); console.log(t.spaceId);`);

  const clicked = step(`${linkTo(NEVER)} ${attempt(`p.click("#go", { timeout: 3000 })`)} ${attempt(`p.evaluate(() => document.title)`, "read")} ${attempt(`p.snapshot()`, "snap")}`);
  check(
    "a click whose page never answers returns within its 3 s timeout and says the page is still loading, not effect-unknown",
    clicked.status === 0 && clicked.receipt?.loading === NEVER && clicked.receipt.code === undefined && clicked.receiptMs < 4000,
    { receipt: clicked.receipt, ms: clicked.receiptMs, status: clicked.status, stderr: clicked.stderr, runMs: clicked.runMs },
  );
  const logged = readActions(paths(home), 1).findLast((l) => l.action === "click")?.receipt;
  check("the timeline logs the click with the page it left loading", logged?.loading === NEVER, { logged });
  check(
    "evaluate later in the same run waits for the load until 10 s after it began, then says it is still loading; snapshot after it says so at once",
    clicked.read?.code === "page-loading" && clicked.snap?.code === "page-loading" && clicked.readMs < 8000 && clicked.snapMs < 1000,
    { read: clicked.read, readMs: clicked.readMs, snap: clicked.snap, snapMs: clicked.snapMs },
  );

  const next = step(`out.url = await p.url(); ${attempt(`p.snapshot()`, "snap")}`);
  check(
    "the next run connects at once, says it stopped the load, and reads the page it left",
    next.status === 0 && next.url === `${FIXTURES}/page2.html` && /heading "Report page"/.test(next.snap ?? "") && next.runMs < 8000 && next.notes?.some((/** @type {string} */ l) => /page p1 of task space 1 .*stopped the load/.test(l) && l.includes("page2.html")),
    { status: next.status, stderr: next.stderr, url: next.url, runMs: next.runMs, notes: next.notes, snap: typeof next.snap === "string" ? next.snap.slice(0, 120) : next.snap },
  );

  const pressed = step(`${linkTo(NEVER)} ${attempt(`p.press("#go", "Enter", { timeout: 2000 })`)} ${attempt(`p.goto("${FIXTURES}/page2.html?after")`, "away")}`);
  check(
    "a key press that starts the load says loading too, and goto() still leaves the loading page",
    pressed.receipt?.loading === NEVER && pressed.receiptMs < 3000 && pressed.away?.code === undefined && pressed.away?.url?.to === `${FIXTURES}/page2.html?after`,
    { receipt: pressed.receipt, ms: pressed.receiptMs, away: pressed.away, status: pressed.status, stderr: pressed.stderr },
  );

  const framed = step(
    `await p.goto("${FIXTURES}/page2.html"); await p.evaluate((u) => document.body.insertAdjacentHTML("beforeend", \`<iframe src="\${u}"></iframe><button id="b" onclick="this.textContent = 'Done'">Go</button>\`), "${NEVER}");
    ${attempt(`p.click("#b")`)} ${attempt(`p.innerText("#b")`, "text")}`,
  );
  check(
    "an iframe that never loads does not make the page count as loading",
    framed.receipt?.code === undefined && framed.receipt?.loading === undefined && framed.receiptMs < 2000 && /Done/.test(framed.text ?? ""),
    { receipt: framed.receipt, ms: framed.receiptMs, text: framed.text, status: framed.status, stderr: framed.stderr },
  );
  const framedNext = step(`${attempt(`p.innerText("#b")`, "text")}`);
  check("the next run connects without stopping anything on the page with the loading iframe", framedNext.status === 0 && /Done/.test(framedNext.text ?? "") && framedNext.notes?.length === 0 && framedNext.runMs < 5000, {
    status: framedNext.status,
    stderr: framedNext.stderr,
    notes: framedNext.notes,
    runMs: framedNext.runMs,
  });

  step(`${attempt(`p.goto("${FIXTURES}/page2.html?start")`, "start")} ${attempt(`p.goto("${NEVER}", { timeout: 2000 })`, "away")} ${attempt(`p.waitForEvent("download", { timeout: 1500 })`, "download")} ${attempt(`p.waitForLoadState("load", { timeout: 1500 })`, "loaded")}`);
  const afterGoto = step(`out.url = await p.url();`);
  check(
    "after a goto() whose server never answers, the next run names the page it still shows, not the one it was loading",
    afterGoto.url === `${FIXTURES}/page2.html?start` && afterGoto.notes?.some((/** @type {string} */ l) => /page p1 of task space 1 .*stopped the load/.test(l) && l.endsWith(`${FIXTURES}/page2.html`)) && !afterGoto.notes?.some((/** @type {string} */ l) => l.includes(NEVER)),
    { url: afterGoto.url, notes: afterGoto.notes, status: afterGoto.status, stderr: afterGoto.stderr },
  );

  const waits = step(`${linkTo(NEVER)} await p.click("#go", { timeout: 1000 }); ${attempt(`p.waitForEvent("download", { timeout: 1500 })`, "download")} ${attempt(`p.waitForLoadState("load", { timeout: 1500 })`, "loaded")}`);
  check(
    "on a loading page waitForEvent(\"download\") keeps to its timeout, and waitForLoadState() says the page is loading instead of returning as if loaded",
    /no download within 1500 ms/.test(waits.download?.error ?? "") && waits.downloadMs < 3000 && waits.loaded?.code === "page-loading" && waits.loadedMs < 3000,
    { download: waits.download, downloadMs: waits.downloadMs, loaded: waits.loaded, loadedMs: waits.loadedMs, status: waits.status, stderr: waits.stderr },
  );

  // Another run's page waiting on a slow server is that run's to wait for: a run starting meanwhile leaves it alone.
  const runA = spawn(process.execPath, [BATON, "run", "--timeout", String(RUN_LIMIT_MS)], { env, stdio: ["pipe", "pipe", "pipe"] });
  let aOut = "";
  runA.stdout.on("data", (d) => (aOut += d));
  const aDone = new Promise((ok) => runA.on("exit", ok));
  runA.stdin.end(`const t = await taskSpace(1); const p = t.page("p1"); ${linkTo(SLOW)} console.log("clicking"); const r = await p.click("#go"); console.log(JSON.stringify(r));`);
  const aStarted = Date.now();
  while (!aOut.includes("clicking") && runA.exitCode === null && Date.now() - aStarted < RUN_LIMIT_MS) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  /** @type {{ notes: string[], runMs: number, status: number, stderr?: string }} */
  let other;
  try {
    const otherOut = execFileSync(process.execPath, [BATON, "run", "--timeout", String(RUN_LIMIT_MS)], { env, input: `const o = await taskSpace("other"); await o.page("p1").url(); await o.finish({ keep: [] });`, encoding: "utf8", stdio: "pipe" });
    other = { notes: otherOut.trim().split("\n").filter((l) => l.startsWith("[baton]")), runMs: Date.now() - t0, status: 0 };
  } catch (e) {
    const err = /** @type {{ status: number, stderr: string }} */ (e);
    other = { notes: [], runMs: Date.now() - t0, status: err.status, stderr: err.stderr };
  }
  await aDone;
  /** @type {any} */
  let aReceipt = null;
  try {
    aReceipt = JSON.parse(aOut.trim().split("\n").at(-1) ?? "null");
  } catch {}
  check(
    "a run that starts while another run's page waits 4 s for its server leaves that load alone, and the first run's click lands on the slow page",
    other.status === 0 && other.notes.length === 0 && other.runMs >= 2000 && aReceipt?.url?.to === SLOW && aReceipt.loading === undefined,
    { notes: other.notes, otherMs: other.runMs, status: other.status, stderr: other.stderr, receipt: aReceipt },
  );

  step(`await t.finish({ keep: [] });`);
} finally {
  if (baton(env, "status").browser) stopBrowser(env);
  server.kill();
  neverAnswers.kill();
  slow.kill();
}
const failed = rows.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: rows.length - failed, failed }));
process.exit(failed ? 1 : 0);

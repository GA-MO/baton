// @ts-check
// What the overlay costs a `baton run`: wall time of each run, start to exit, for three sides on one
// agent Chrome, in alternating rounds so drift favours none.
//   base    BASE_BATON (a checkout without the overlay); the overlay listener is stopped first
//   overlay this checkout, cursor off (the default)
//   cursor  this checkout, `baton overlay --cursor on`
// Two scripts: the README's (open a space, goto about:blank, read readyState, finish) and a click-heavy
// one (20 clicks on a page of 20 buttons). Each batch starts with one run that is not counted. A run
// that exits non-zero or prints the wrong thing counts as an error. Prints one JSON line per side and
// script with median, min, max and errors, and writes every time to OUT. ONLY=readme|clicks runs one script.
//   BATON_HOME=<scratch dir> BATON_PORT=9581 BASE_BATON=<base checkout>/bin/baton.js node test/e2e/overlay-bench.js
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAlive } from "../../src/store.js";
import { BATON, scratchEnv, stopBrowser } from "./harness.js";

const { home, env } = scratchEnv();
const BASE = process.env.BASE_BATON;
if (!BASE || !fs.existsSync(BASE)) throw new Error("set BASE_BATON to bin/baton.js of a checkout without the overlay");
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const OUT = process.env.OUT ?? path.join(path.dirname(home), "overlay-bench.json");

const README = `const task = await taskSpace("measure a run");
const page = task.page("p1");
await page.goto("about:blank");
console.log(await page.evaluate(() => document.readyState));
await task.finish({ keep: [] });`;
const CLICKS = `const task = await taskSpace("measure clicks");
const page = task.page("p1");
await page.goto("about:blank");
await page.evaluate(() => {
  document.body.innerHTML = Array.from({ length: 20 }, (_, i) => '<button id="b' + i + '" style="margin:8px;padding:8px 14px">Button ' + i + '</button>').join("");
  window.clicks = 0;
  for (const b of document.querySelectorAll("button")) b.addEventListener("click", (e) => { if (e.isTrusted) window.clicks++; });
});
for (let i = 0; i < 20; i++) await page.click("#b" + i);
console.log(await page.evaluate(() => window.clicks));
await task.finish({ keep: [] });`;
const SCRIPTS = [
  { name: "readme", code: README, expect: "complete", runs: 7 },
  { name: "clicks", code: CLICKS, expect: "20", runs: 5 },
].filter((s) => !process.env.ONLY || s.name === process.env.ONLY);

/** @param {string} bin @param {string[]} args */
const cli = (bin, args) => spawnSync(process.execPath, [bin, ...args], { env, encoding: "utf8" });
/** Stops the overlay listener and waits until it is gone, so no base run's page gets the overlay. */
const stopListener = () => {
  let pid;
  try {
    pid = JSON.parse(fs.readFileSync(path.join(home, "overlay-listener.json"), "utf8")).pid;
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 100 && isAlive(pid); i++) spawnSync("/bin/sleep", ["0.02"]);
};
const SIDES = /** @type {const} */ ([
  { name: "base", bin: BASE, before: stopListener },
  { name: "overlay", bin: BATON, before: () => cli(BATON, ["overlay", "--cursor", "off"]) },
  { name: "cursor", bin: BATON, before: () => cli(BATON, ["overlay", "--cursor", "on"]) },
]);

/** @param {string} bin @param {string} code */
function timed(bin, code) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [bin, "run"], { env, input: code, encoding: "utf8" });
  return { ms: Number(process.hrtime.bigint() - t0) / 1e6, status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

cli(BATON, ["start"]);
/** @type {Record<string, { ms: number[], errors: string[] }>} */
const results = {};
const loads = [];
try {
  for (let round = 0; round < ROUNDS; round++) {
    const order = SIDES.map((_, i) => SIDES[(i + round) % SIDES.length]);
    for (const script of SCRIPTS) {
      for (const side of order) {
        side.before();
        timed(side.bin, script.code);
        const key = `${side.name} ${script.name}`;
        results[key] ??= { ms: [], errors: [] };
        loads.push(os.loadavg()[0]);
        for (let i = 0; i < script.runs; i++) {
          const r = timed(side.bin, script.code);
          if (r.status !== 0 || r.out !== script.expect) results[key].errors.push(`exit ${r.status}: ${r.out} ${r.err}`.slice(0, 200));
          else results[key].ms.push(r.ms);
        }
      }
    }
  }
} finally {
  cli(BATON, ["overlay", "--cursor", "off"]);
  stopListener();
  stopBrowser(env);
}
const median = (/** @type {number[]} */ xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const summary = Object.entries(results).map(([key, r]) => ({
  side: key,
  runs: r.ms.length,
  medianMs: Math.round(median(r.ms)),
  minMs: Math.round(Math.min(...r.ms)),
  maxMs: Math.round(Math.max(...r.ms)),
  errors: r.errors.length,
}));
for (const s of summary) console.log(JSON.stringify(s));
fs.writeFileSync(OUT, JSON.stringify({ rounds: ROUNDS, cpus: os.cpus().length, load1: { min: Math.min(...loads), max: Math.max(...loads) }, summary, results }, null, 1));
console.log(JSON.stringify({ written: OUT, load1: { min: Math.min(...loads).toFixed(2), max: Math.max(...loads).toFixed(2) } }));

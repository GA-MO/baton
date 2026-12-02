// @ts-check
// Frame rate and CPU of `baton space <id> live`, with a Node client in place of Baton's window, so the
// window's own decode and draw are not in these numbers. One JSON line per phase; CPU is percent of one
// core over the phase. The first seconds after Chrome starts are busy with its own startup, so the
// no-stream baseline is taken after the live process has gone.
//   BATON_HOME=<scratch dir> BATON_PORT=9531 node test/e2e/measure.js [seconds per phase]
import path from "node:path";
import { FIXTURES, cpuPercent, cpuSnapshot, fixtureServer, liveClient, pageEval, runScript, scratchEnv, sleep, stopBrowser } from "./harness.js";

const SECONDS = Number(process.argv[2] ?? 10);
const { home, port, env } = scratchEnv();
const server = await fixtureServer();
runScript(env, `const t = await taskSpace("measure"); await t.page("p1").goto("${FIXTURES}/form.html");`);
const profile = `--user-data-dir=${path.join(home, "user-data")}`;
const chrome = (/** @type {number} */ _pid, /** @type {string} */ cmd) => cmd.includes(profile);
const anim = (/** @type {boolean} */ on) => pageEval(port, `setAnim(${on})`);

/** @param {string} name @param {{ frames: { meta: any, bytes: number }[], pid: number } | null} live */
async function phase(name, live) {
  await sleep(1500);
  const a = cpuSnapshot();
  const n0 = live?.frames.length ?? 0;
  const t0 = Date.now();
  await sleep(SECONDS * 1000);
  const b = cpuSnapshot();
  const secs = (Date.now() - t0) / 1000;
  const got = live?.frames.slice(n0) ?? [];
  console.log(
    JSON.stringify({
      phase: name,
      fps: Math.round((got.length / secs) * 10) / 10,
      png: got.filter((f) => f.meta.format === "png").length,
      KBps: Math.round(got.reduce((s, f) => s + f.bytes, 0) / 1024 / secs),
      chromeCpu: cpuPercent(a, b, secs, chrome),
      liveCpu: live ? cpuPercent(a, b, secs, (pid) => pid === live.pid) : null,
    }),
  );
}

await sleep(10_000);
const live = await liveClient(env, 1);
const watched = { frames: live.frames, pid: /** @type {number} */ (live.proc.pid) };
live.send({ type: "view", width: 1280, height: 768, dpr: 2 });
live.send({ type: "stream", on: true });
await phase("still page, streaming", watched);
await pageEval(port, "document.querySelector('#user').focus()");
await phase("still page with a focused field (blinking caret), streaming", watched);
await pageEval(port, "document.activeElement.blur()");
await anim(true);
await phase("animating page, streaming", watched);
live.send({ type: "stream", on: false });
await phase("animating page, stream off (window hidden)", watched);
await anim(false);
await phase("still page, stream off", watched);
live.ws.close();
live.proc.stdin?.end();
await new Promise((r) => live.proc.once("exit", r));
await anim(true);
await phase("animating page, no live process", null);
await anim(false);
await phase("still page, no live process", null);
stopBrowser(env);
server.kill();

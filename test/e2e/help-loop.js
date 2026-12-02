// @ts-check
// Repeats one case: a run waits in requestHelp, the user clicks a link that calls confirm() through the
// live view, and the dialog must reach Baton. Prints one JSON line per round.
//   BATON_HOME=<scratch dir> BATON_PORT=9531 node test/e2e/help-loop.js [rounds]
import { spawn } from "node:child_process";
import { BATON, FIXTURES, baton, fixtureServer, liveClient, pageEval, runScript, scratchEnv, sleep, stopBrowser } from "./harness.js";

const ROUNDS = Number(process.argv[2] ?? 5);
const { port, env } = scratchEnv();
const server = await fixtureServer();
runScript(env, `const t = await taskSpace("help"); await t.page("p1").goto("${FIXTURES}/form.html");`);
const live = await liveClient(env, 1);
live.send({ type: "view", width: 1280, height: 768, dpr: 2 });
live.send({ type: "stream", on: true });
await sleep(1000);
let failed = 0;
for (let round = 1; round <= ROUNDS; round++) {
  live.msgs.length = 0;
  const helper = spawn(process.execPath, [BATON, "run"], { env, stdio: ["pipe", "pipe", "inherit"] });
  helper.stdin.end(`const t = await taskSpace(1); await t.requestHelp("code", { timeout: 30000 });`);
  await live.waitFor((m) => m.type === "state" && m.helpReason === "code", 8000);
  const { x, y } = await pageEval(port, `(() => { const r = document.querySelector("#ask").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  live.send({ type: "mouse", event: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  live.send({ type: "mouse", event: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  const dialog = await live.waitFor((m) => m.type === "dialog", 3000);
  if (dialog) live.send({ type: "dialog", id: dialog.id, accept: true });
  await sleep(300);
  const events = await Promise.race([pageEval(port, "window.__events.slice(-3).map((e) => e.text)"), sleep(1500).then(() => "page not answering")]);
  baton(env, "space", "1", "release");
  await new Promise((r) => helper.once("exit", r));
  if (!dialog) failed++;
  console.log(JSON.stringify({ round, dialog: Boolean(dialog), seen: live.msgs.map((m) => (m.type === "page" ? `page ${m.label}` : m.type)), events }));
}
live.ws.close();
live.proc.stdin?.end();
await new Promise((r) => live.proc.once("exit", r));
stopBrowser(env);
server.kill();
process.exit(failed ? 1 : 0);

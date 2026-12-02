// @ts-check
// Every Chrome launch makes a code sign clone, a 1.5 GB copy of Chrome.app in $TMPDIR/../X, which Chrome
// removes only when it quits; a signal leaves it behind. `baton stop` and the harness's quitChrome, which
// the other scripts end their Chromes with, must both leave no clone. A Chrome the user starts during the
// run makes a clone of its own, which fails this script; run it again.
// Prints one JSON line per check and exits 1 if any fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9586 node test/e2e/clones.js
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BATON, USERS_CHROME_FLAGS, codeSignClones, quitChrome, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, port, env } = scratchEnv();
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};

/** Runs `launch` and `quit`, and returns the clones the launch made and those still there after the quit. @param {() => void} launch @param {() => void} quit */
async function clonesAround(launch, quit) {
  const before = new Set(codeSignClones());
  launch();
  await sleep(2000);
  const made = codeSignClones().filter((c) => !before.has(c));
  quit();
  let left = made;
  for (let i = 0; i < 50 && left.length > 0; i++, await sleep(200)) left = made.filter((c) => fs.existsSync(c));
  return { made, left };
}

const agent = await clonesAround(
  () => execFileSync(process.execPath, [BATON, "start"], { env }),
  () => stopBrowser(env),
);
check("baton start makes a clone and baton stop leaves none", agent.made.length > 0 && agent.left.length === 0, agent);

const usersData = path.join(home, "users-chrome");
let pid = 0;
const users = await clonesAround(
  () => (pid = /** @type {number} */ (spawn(CHROME, [`--user-data-dir=${usersData}`, ...USERS_CHROME_FLAGS, `--remote-debugging-port=${port + 3}`, "--headless=new"], { stdio: "ignore" }).pid)),
  () => quitChrome(port + 3, pid),
);
check("quitChrome leaves no clone", users.made.length > 0 && users.left.length === 0, users);

const failed = rows.filter((r) => !r.ok);
console.log(JSON.stringify({ summary: `${rows.length - failed.length}/${rows.length} ok` }));
process.exit(failed.length ? 1 : 0);

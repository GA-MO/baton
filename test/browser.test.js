// @ts-check
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { browserState, chromeProcesses, ensureRunning, renders, seedProfile } from "../src/browser.js";
import { ensureDirs, paths } from "../src/store.js";
import { tempDir } from "./tmp.js";

/** A plain TCP listener that is not a CDP endpoint, like `python3 -m http.server`. */
async function listener() {
  const server = net.createServer((s) => s.on("error", () => {}).end("HTTP/1.0 404 Not Found\r\n\r\n"));
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  return { server, port: /** @type {net.AddressInfo} */ (server.address()).port };
}

test("a port held by a program that is not CDP is a port conflict, and a free one is stopped", async () => {
  const p = paths(tempDir("baton-browser-"));
  const { server, port } = await listener();
  try {
    assert.deepEqual(await browserState(p, port), { state: "port-conflict", port });
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.deepEqual(await browserState(p, port), { state: "stopped" });
});

/** A fake CDP endpoint whose browser id is `wsUrl`. */
async function cdpLike(/** @type {string} */ wsUrl) {
  const server = http.createServer((_, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: wsUrl })));
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  return { server, port: /** @type {net.AddressInfo} */ (server.address()).port };
}

test("the remembered endpoint counts only while the same browser answers on it", async () => {
  const p = paths(tempDir("baton-browser-"));
  const wsUrl = "ws://127.0.0.1/devtools/browser/aaaa";
  const { server, port } = await cdpLike(wsUrl);
  try {
    fs.writeFileSync(p.endpoint, JSON.stringify({ pid: process.pid, port, wsUrl }));
    assert.deepEqual(await browserState(p, port), { state: "running", pid: process.pid, port, wsUrl });
    fs.writeFileSync(p.endpoint, JSON.stringify({ pid: process.pid, port, wsUrl: "ws://127.0.0.1/devtools/browser/another-launch" }));
    assert.deepEqual(await browserState(p, port), { state: "port-conflict", port }, "a different browser on the port is not ours");
    fs.writeFileSync(p.endpoint, JSON.stringify({ pid: 2 ** 22 + 7, port, wsUrl }));
    assert.deepEqual(await browserState(p, port), { state: "port-conflict", port }, "a dead pid is not ours");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("start fails at once on a taken port, names the port and BATON_PORT, and launches no Chrome", async () => {
  const p = paths(tempDir("baton-browser-"));
  ensureDirs(p);
  const { server, port } = await listener();
  const started = Date.now();
  try {
    await assert.rejects(ensureRunning(p, port), (e) => {
      assert.equal(/** @type {any} */ (e).code, "browser-unavailable");
      assert.match(/** @type {Error} */ (e).message, new RegExp(`port ${port} is in use by another program.*BATON_PORT`));
      return true;
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.ok(Date.now() - started < 2000, "failed fast");
  assert.deepEqual(fs.readdirSync(p.userData), [], "Chrome never ran on the profile");
});

test("the agent profile starts with the password manager, browser sign-in and the first-run window off, keeping its other settings", () => {
  const p = paths(tempDir("baton-browser-"));
  fs.mkdirSync(path.join(p.userData, "Default"), { recursive: true });
  fs.writeFileSync(path.join(p.userData, "Default", "Preferences"), JSON.stringify({ signin: { allowed: true, other: 1 }, homepage: "https://example.com/" }));
  seedProfile(p);
  const prefs = JSON.parse(fs.readFileSync(path.join(p.userData, "Default", "Preferences"), "utf8"));
  const local = JSON.parse(fs.readFileSync(path.join(p.userData, "Local State"), "utf8"));
  assert.equal(prefs.credentials_enable_service, false);
  assert.equal(prefs.credentials_enable_autosignin, false);
  assert.deepEqual(prefs.signin, { allowed: false, other: 1, allowed_on_next_startup: false }, "Chrome copies allowed_on_next_startup into allowed at startup");
  assert.equal(prefs.translate.enabled, false, "the translate bubble opened over the user's screen for a Thai page");
  assert.equal(prefs.homepage, "https://example.com/");
  assert.equal(local.browser.first_run_finished, true);
  assert.equal(local.user_experience_metrics.reporting_enabled, false);
});

test("the pid Baton raises comes only from a main Chrome process on its exact profile", () => {
  const ours = "/Users/me/Library/Application Support/Baton/user-data";
  const bin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const lines = [
    { pid: 100, command: bin },
    { pid: 101, command: `${bin} --flag-switches-begin --flag-switches-end` },
    { pid: 102, command: `${bin} --user-data-dir=${ours}-old --remote-debugging-port=9333` },
    { pid: 103, command: `${bin.replace("Google Chrome.app", "Google Chrome Beta.app")} --user-data-dir=${ours} --remote-debugging-port=9333` },
    { pid: 104, command: `/bin/zsh -c ${bin} --user-data-dir=${ours} --remote-debugging-port=9333` },
    { pid: 105, command: `${bin} Helper --type=renderer --user-data-dir=${ours}` },
    { pid: 106, command: `${bin} --user-data-dir=${ours} --remote-debugging-port=9333 --no-startup-window` },
  ];
  assert.deepEqual(chromeProcesses(lines, ours, bin), [{ pid: 106, port: 9333 }]);
});

// The next port up from home.test.js's, because test files run at the same time.
const E2E_PORT = process.env.BATON_E2E_PORT && Number(process.env.BATON_E2E_PORT) + 1;
const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));

/**
 * A scratch agent Chrome on BATON_E2E_PORT, a page that shows its cookie in its title, and the CLI.
 * `freeze()` stops the Chrome's network service, which leaves CDP answering and every new page blank.
 */
async function stuckChromeFixture() {
  const home = tempDir("baton-render-");
  const env = { ...process.env, BATON_HOME: home, BATON_PORT: String(E2E_PORT) };
  /** @param {string[]} args @returns {Promise<{ status: number, stdout: string, stderr: string, ms: number }>} */
  const cli = (...args) => {
    const started = Date.now();
    return new Promise((resolve) =>
      execFile(process.execPath, [BIN, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) =>
        resolve({ status: err ? Number(/** @type {any} */ (err).code) : 0, stdout, stderr, ms: Date.now() - started }),
      ),
    );
  };
  const server = http.createServer((req, res) => {
    if (req.url === "/set") return res.writeHead(200, { "set-cookie": "sid=kept; Max-Age=3600; Path=/", "content-type": "text/html" }).end("<title>set</title>");
    res.writeHead(200, { "content-type": "text/html" }).end(`<title>${req.headers.cookie ?? "no cookie"}</title>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const site = `http://127.0.0.1:${/** @type {net.AddressInfo} */ (server.address()).port}`;
  const chromePid = () => JSON.parse(fs.readFileSync(paths(home).endpoint, "utf8")).pid;
  /** @type {number[]} */
  const stopped = [];
  /** The network service's pid, remembered so cleanup can resume it. */
  const networkService = () => {
    const ps = execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" });
    const line = ps.split("\n").find((l) => l.includes(`--user-data-dir=${paths(home).userData} `) && l.includes("NetworkService"));
    assert.ok(line, "the scratch Chrome has a network service");
    const pid = Number(line.trim().split(/\s+/)[0]);
    stopped.push(pid);
    return pid;
  };
  let freezing = Promise.resolve();
  let freeze = false;
  /** Until cleanup, stops the network service of each Chrome that starts on the profile from now on. */
  const freezeEachNew = () => {
    freeze = true;
    freezing = (async () => {
      while (freeze) {
        const ps = await new Promise((resolve) => execFile("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }, (_, out) => resolve(out ?? "")));
        for (const line of ps.split("\n")) {
          const pid = Number(line.trim().split(/\s+/)[0]);
          if (!line.includes(`--user-data-dir=${paths(home).userData} `) || !line.includes("NetworkService") || stopped.includes(pid)) continue;
          try {
            process.kill(pid, "SIGSTOP");
            stopped.push(pid);
          } catch {}
        }
      }
    })();
  };
  return {
    home,
    cli,
    site,
    chromePid,
    networkService,
    freezeEachNew,
    cleanup: async () => {
      freeze = false;
      await freezing;
      // A stuck Chrome that `baton stop` signals leaves its code sign clone behind.
      for (const pid of stopped) {
        try {
          process.kill(pid, "SIGCONT");
        } catch {}
      }
      await cli("stop");
      await new Promise((r) => server.close(r));
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

test(
  "a run on a Chrome that answers CDP but renders no new page restarts it and runs on, with the profile's cookies",
  { skip: E2E_PORT ? false : "set BATON_E2E_PORT to a free port, and the next one free, to launch a real Chrome" },
  async () => {
    const f = await stuckChromeFixture();
    try {
      const set = await f.cli("run", "-e", `const t = await taskSpace("cookie"); await t.page("p1").goto("${f.site}/set"); await t.finish();`);
      assert.equal(set.status, 0, set.stderr);
      // A cookie lands on disk when Chrome quits; one that is stuck later cannot write it.
      assert.equal((await f.cli("stop")).status, 0);
      assert.equal((await f.cli("start")).status, 0);
      const stuck = f.chromePid();
      process.kill(f.networkService(), "SIGSTOP");

      const r = await f.cli("run", "-e", `const t = await taskSpace("after"); const p = t.page("p1"); await p.goto("${f.site}/"); console.log(await p.title()); await t.finish();`);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, new RegExp(`agent Chrome \\(pid ${stuck}\\) stopped rendering pages; restarting it`));
      const file = /What it looked like is saved in (\S+\.json)/.exec(r.stderr)?.[1];
      assert.ok(file, r.stderr);
      const evidence = JSON.parse(fs.readFileSync(file, "utf8"));
      assert.equal(evidence.chrome.pid, stuck);
      assert.match(evidence.chrome.version, /^Chrome\/\d+\./, "the running Chrome still answered /json/version");
      assert.equal(evidence.check.title, "", "the check page never got its title");
      assert.ok(evidence.check.waitedMs >= 10_000);
      const ns = evidence.processes.find((/** @type {any} */ proc) => proc.type === "utility network.mojom.NetworkService");
      assert.equal(ns?.state, "stopped", JSON.stringify(evidence.processes));
      assert.ok(ns.openFiles > 0 && ns.openFiles < 1000, `${ns.openFiles} open descriptors`);
      assert.ok(evidence.processes.some((/** @type {any} */ proc) => proc.type === "browser" && proc.pid === stuck));
      assert.equal(typeof evidence.targets.page, "number", "CDP still listed its targets");
      const status = await f.cli("status", "--json");
      assert.deepEqual(JSON.parse(status.stdout).lastRenderHang, { at: evidence.at, file });
      assert.ok((await f.cli("status")).stdout.replace(/\s+/g, "").includes(`Renderhang${evidence.at}·${file}`), "status names the hang, wrapped to the terminal");
      assert.equal(r.stdout.trim(), "sid=kept", "the page loaded in the new Chrome, signed in");
      assert.notEqual(f.chromePid(), stuck);
      assert.ok(r.ms < 30_000, `recovered in ${r.ms} ms`);

      const healthy = await f.cli("run", "-e", `const t = await taskSpace("again"); await t.page("p1").goto("${f.site}/"); await t.finish();`);
      assert.equal(healthy.status, 0, healthy.stderr);
      assert.doesNotMatch(healthy.stderr, /restarting/, "a Chrome that renders is left running");
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "a Chrome that still renders nothing after the restart is saved too, and the error names both files",
  { skip: E2E_PORT ? false : "set BATON_E2E_PORT to a free port, and the next one free, to launch a real Chrome" },
  async () => {
    const f = await stuckChromeFixture();
    try {
      assert.equal((await f.cli("start")).status, 0);
      const stuck = f.chromePid();
      process.kill(f.networkService(), "SIGSTOP");
      f.freezeEachNew();
      const r = await f.cli("run", "-e", `const t = await taskSpace("after"); await t.page("p1").goto("${f.site}/"); await t.finish();`);
      assert.equal(r.status, 3, r.stderr);
      const restarted = f.chromePid();
      assert.notEqual(restarted, stuck);
      const said = new RegExp(
        `does not render pages: .* even after a restart\\. Tell the user\\. What the stuck Chrome looked like is saved in (\\S+\\.json); what the new one \\(pid ${restarted}\\) looks like is saved in (\\S+\\.json)`,
      ).exec(r.stderr);
      assert.ok(said, r.stderr);
      const [, first, second] = said;
      assert.notEqual(first, second);
      const old = JSON.parse(fs.readFileSync(first, "utf8"));
      const now = JSON.parse(fs.readFileSync(second, "utf8"));
      assert.equal(old.chrome.pid, stuck);
      assert.equal(old.afterRestart, null);
      assert.equal(now.chrome.pid, restarted);
      assert.deepEqual(now.afterRestart, { previous: first });
      assert.equal(now.check.title, "", "the new Chrome's check page never got its title either");
      const ns = now.processes.find((/** @type {any} */ proc) => proc.type === "utility network.mojom.NetworkService");
      assert.equal(ns?.state, "stopped", JSON.stringify(now.processes));
      assert.deepEqual(JSON.parse((await f.cli("status", "--json")).stdout).lastRenderHang, { at: now.at, file: second });
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "a stuck Chrome is restarted even when what it looked like cannot be saved",
  { skip: E2E_PORT ? false : "set BATON_E2E_PORT to a free port, and the next one free, to launch a real Chrome" },
  async () => {
    const f = await stuckChromeFixture();
    try {
      assert.equal((await f.cli("start")).status, 0);
      const stuck = f.chromePid();
      fs.writeFileSync(paths(f.home).diagnostics, "a file where the directory goes");
      process.kill(f.networkService(), "SIGSTOP");
      const r = await f.cli("run", "-e", `const t = await taskSpace("after"); await t.page("p1").goto("${f.site}/"); await t.finish();`);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, new RegExp(`agent Chrome \\(pid ${stuck}\\) stopped rendering pages; restarting it.* What it looked like could not be saved: `));
      assert.notEqual(f.chromePid(), stuck);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "a navigation in a Chrome that stops rendering during the run fails as browser-unavailable, saying so, instead of a bare timeout",
  { skip: E2E_PORT ? false : "set BATON_E2E_PORT to a free port, and the next one free, to launch a real Chrome" },
  async () => {
    const f = await stuckChromeFixture();
    try {
      assert.equal((await f.cli("start")).status, 0);
      const r = await f.cli(
        "run",
        "-e",
        `const p = (await taskSpace("mid-run")).page("p1"); process.kill(${f.networkService()}, "SIGSTOP"); await p.goto("${f.site}/", { timeout: 3000 });`,
      );
      assert.equal(r.status, 3, r.stderr);
      assert.match(r.stderr, /the agent browser does not render pages: .* The next baton run restarts Chrome/);
      assert.ok(r.ms < 25_000, `stopped after ${r.ms} ms`);
    } finally {
      await f.cleanup();
    }
  },
);

test("the render check runs `meanwhile` after asking for its page, and a throw there is not the browser's failure", async () => {
  /** @type {string[]} */
  const calls = [];
  let title = "";
  const send = async (/** @type {string} */ method, /** @type {any} */ params) => {
    calls.push(method);
    if (method === "Target.createTarget") title = decodeURIComponent(/<title>(.*)<\/title>/.exec(params.url)?.[1] ?? "");
    return method === "Target.createTarget" ? { targetId: "t1" } : { targetInfo: { title } };
  };
  const check = await renders(send, () => {
    calls.push("meanwhile");
    throw new Error("playwright-core is missing");
  });
  assert.equal(check.ok, true);
  assert.deepEqual(calls.slice(0, 2), ["Target.createTarget", "meanwhile"]);
});

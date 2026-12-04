// @ts-check
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { scratch, writeHistory } from "./chrome-fixtures.js";
import { tempDir } from "./tmp.js";

const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));

const APP_DATA = /** @type {Record<string, { variable: string, below: string[] }>} */ ({
  darwin: { variable: "HOME", below: ["Library", "Application Support", "Baton"] },
  win32: { variable: "LOCALAPPDATA", below: ["Baton"] },
})[process.platform];

test("without BATON_HOME, the home is ~/Library/Application Support/Baton on macOS and %LOCALAPPDATA%\\Baton on Windows", () => {
  const user = fs.realpathSync(tempDir("baton-user-"));
  try {
    const env = { ...process.env, [APP_DATA.variable]: user, BATON_PORT: "9399" };
    delete env.BATON_HOME;
    const r = spawnSync(process.execPath, [BIN, "status", "--json"], { encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    const home = path.join(user, ...APP_DATA.below);
    assert.equal(JSON.parse(r.stdout).home, home);
    assert.ok(fs.statSync(path.join(home, "user-data")).isDirectory());
  } finally {
    fs.rmSync(user, { recursive: true, force: true });
  }
});

const E2E_PORT = process.env.BATON_E2E_PORT;

test(
  "a home path with a space works through import, start, run with a download, and stop against the real Chrome",
  { skip: E2E_PORT ? false : "set BATON_E2E_PORT to a free port to launch a real Chrome" },
  async () => {
    const s = scratch();
    const home = path.join(s.root, "Application Support", "Baton");
    const env = { ...process.env, BATON_HOME: home, BATON_PORT: String(E2E_PORT) };
    const baton = async (/** @type {string[]} */ ...args) => {
      const { stdout } = await promisify(execFile)(process.execPath, [BIN, ...args], { env, encoding: "utf8" });
      return stdout;
    };
    const server = http.createServer((req, res) => {
      if (req.url === "/report.csv") return res.writeHead(200, { "content-disposition": "attachment; filename=report.csv" }).end("a,b\n1,2\n");
      res.writeHead(200, { "content-type": "text/html" }).end(`<title>Baton e2e</title><a href="/report.csv">Export</a>`);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
    const site = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}/`;
    try {
      writeHistory(path.join(s.profile, "History"));
      assert.deepEqual(JSON.parse(await baton("import", "--only", "trello.com", "--chrome-dir", s.chromeDir, "--json")).items.history, 2);

      const started = await baton("start");
      assert.match(started, /✔ {2}Agent Chrome {2}running · pid \d+ · port \d+/);
      assert.ok(started.replace(/\s+/g, "").includes(home.replace(/\s+/g, "")), started);
      const status = JSON.parse(await baton("status", "--json"));
      assert.equal(status.home, home);
      assert.equal(status.browser.state, "running", "the Chrome on the profile with a space in its path is recognized as ours");

      const saved = path.join(s.root, "saved report.csv");
      const out = await baton(
        "run",
        "-e",
        `const task = await taskSpace("space in home");
         const page = task.page("p1");
         await page.goto(${JSON.stringify(site)});
         const dl = page.waitForEvent("download", { timeout: 30000 });
         await page.click("text=Export");
         await (await dl).saveAs(${JSON.stringify(saved)});
         const found = await history.search("board");
         console.log(JSON.stringify({ title: await page.title(), history: found.map((h) => h.url) }));
         await task.finish({ keep: [] });`,
      );
      assert.deepEqual(JSON.parse(out.trim().split("\n").at(-1) ?? ""), { title: "Baton e2e", history: ["https://trello.com/b/abc/board"] });
      assert.equal(fs.readFileSync(saved, "utf8"), "a,b\n1,2\n");
    } finally {
      await baton("stop").catch(() => {});
      await new Promise((r) => server.close(r));
      s.cleanup();
    }
  },
);

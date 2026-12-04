// @ts-check
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { test } from "node:test";
import { parseRelease, newer, latestUrl } from "../src/self-update.js";
import { ROOT, cliArchive, installScript, nodeDist, releaseServer, testKey } from "./cli-release.js";
import { tempDir } from "./tmp.js";

const skip = process.platform !== "darwin" && "install.sh installs on macOS only";
const NO_NODE = "/usr/bin:/bin:/usr/sbin:/sbin";
const NO_GITHUB = "http://127.0.0.1:9/latest.json";
const NODE = nodeDist("22.23.2");

/** @param {string} version @param {ReturnType<typeof testKey>} key @param {ReturnType<typeof nodeDist>} [node] */
const archive = (version, key, node = NODE) => cliArchive(version, { key, node });

/** @param {string} version @param {ReturnType<typeof testKey>} key */
function installed(version, key) {
  const dir = fs.realpathSync(tempDir("baton-update-"));
  const mac = { home: path.join(dir, "home"), apps: path.join(dir, "Applications"), chrome: path.join(dir, "Google Chrome.app") };
  fs.mkdirSync(path.join(mac.home, ".claude"), { recursive: true });
  fs.mkdirSync(mac.apps);
  fs.mkdirSync(mac.chrome);
  const r = spawnSync("bash", [installScript(key.pubkey)], {
    encoding: "utf8",
    env: { PATH: NO_NODE, USER: process.env.USER, HOME: mac.home, BATON_APPS_DIR: mac.apps, BATON_CHROME_APP: mac.chrome, BATON_PORT: "9398", BATON_UPDATE_URL: NO_GITHUB, BATON_CLI_URL: `file://${archive(version, key)}`, BATON_NODE_DIST: `file://${NODE.dist}` },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { ...mac, dir: path.join(mac.home, ".local", "share", "baton"), bin: path.join(mac.home, ".local", "bin", "baton") };
}

/**
 * @param {string} file @param {string[]} args @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ status: number | null, out: string, err: string }>}
 */
function runAsync(file, args, env) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => resolve({ status, out, err }));
  });
}

/** @param {ReturnType<typeof installed>} mac @param {string} updateUrl @param {string} [nodeUrl] */
const envOf = (mac, updateUrl, nodeUrl = "http://127.0.0.1:9/node") => ({ PATH: NO_NODE, HOME: mac.home, BATON_PORT: "9398", BATON_UPDATE_URL: updateUrl, BATON_NODE_DIST: nodeUrl });

/** @param {ReturnType<typeof installed>} mac @param {string[]} args @param {string} [updateUrl] @param {string} [nodeUrl] */
const baton = (mac, args, updateUrl = NO_GITHUB, nodeUrl = undefined) => runAsync(mac.bin, args, envOf(mac, updateUrl, nodeUrl));

/** @param {ReturnType<typeof installed>} mac */
const checkIsDue = (mac) => fs.writeFileSync(path.join(mac.dir, "update-check.json"), JSON.stringify({ checkedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), latestCli: null }));

const checked = (/** @type {ReturnType<typeof installed>} */ mac) => JSON.parse(fs.readFileSync(path.join(mac.dir, "update-check.json"), "utf8"));

/** @param {() => boolean} done @param {string} what */
async function waitFor(done, what) {
  for (let i = 0; i < 100; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const versions = (/** @type {ReturnType<typeof installed>} */ mac) => fs.readdirSync(path.join(mac.dir, "versions")).sort();

test("an older CLI says on stderr that a release is out, and baton update installs it", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const server = await releaseServer();
  try {
    server.publish("0.3.1", archive("0.3.1", key), key);
    checkIsDue(mac);
    const quiet = await baton(mac, ["agents"], server.latestUrl);
    assert.equal(quiet.status, 0);
    assert.equal(quiet.err, "");
    await waitFor(() => checked(mac).latestCli === "0.3.1", "the background check");
    assert.deepEqual(server.requests, ["GET /latest.json baton/0.3.0"]);

    const told = await baton(mac, ["agents"], server.latestUrl);
    assert.equal(told.status, 0);
    assert.equal(told.out, quiet.out, "stdout is what it was");
    assert.equal(told.err, "baton: Baton 0.3.1 is available (this is 0.3.0). Run baton update to install it.\n", "plain stderr keeps the one-line notice");
    assert.equal((await baton(mac, ["agents", "--json"], server.latestUrl)).err, "", "no notice for --json callers");
    assert.equal(server.requests.length, 1, "one check a day");

    const up = await baton(mac, ["update"], server.latestUrl);
    assert.equal(up.status, 0, up.err);
    assert.match(up.out, /✔ {2}baton {2}downloaded, signature checked, installed\n[\s\S]*◍ Updated baton 0\.3\.0 to 0\.3\.1\.\n/);
    assert.equal((await baton(mac, ["--version"])).out, "0.3.1\n");
    assert.equal(fs.readlinkSync(path.join(mac.dir, "current")), "versions/0.3.1");
    assert.deepEqual(versions(mac), ["0.3.0", "0.3.1"], "the replaced version stays for batons still running it");
    assert.equal(fs.readlinkSync(path.join(mac.home, ".claude", "skills", "baton")), path.join(mac.dir, "current", "skill"));
    const after = await baton(mac, ["agents"], server.latestUrl);
    assert.equal(after.err, "");
    assert.equal(after.out.replace("0.3.1", "0.3.0"), quiet.out, "the same rows, under the new version's heading");

    const again = await baton(mac, ["update"], server.latestUrl);
    assert.equal(again.status, 0, again.err);
    assert.match(again.out, /◍ baton 0\.3\.1 is up to date\.\n/);
  } finally {
    await server.close();
  }
});

test("a baton mcp started before two updates keeps running scripts from the version it started on", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const server = await releaseServer();
  const mcp = spawn(mac.bin, ["mcp"], { env: { ...envOf(mac, NO_GITHUB), BATON_PORT: "80" }, stdio: ["pipe", "pipe", "inherit"] });
  try {
    const lines = readline.createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
    /** @param {number} id @param {string} method @param {object} params */
    const call = async (id, method, params) => {
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return JSON.parse((await lines.next()).value);
    };
    assert.equal((await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } })).result.serverInfo.version, "0.3.0");
    for (const v of ["0.3.1", "0.3.2"]) {
      server.publish(v, archive(v, key), key);
      const up = await baton(mac, ["update"], server.latestUrl);
      assert.equal(up.status, 0, up.err);
    }
    assert.deepEqual(versions(mac), ["0.3.0", "0.3.1", "0.3.2"], "0.3.0 stays while the mcp server runs it");
    const ran = await call(2, "tools/call", { name: "run", arguments: { script: "console.log(1)" } });
    const text = ran.result.content.map((/** @type {{ text: string }} */ c) => c.text).join("\n");
    assert.match(text, /BATON_PORT must be a port number, got 80/, "the run started from 0.3.0's files and reached its own port check");
    await new Promise((r) => (mcp.on("exit", r), mcp.stdin.end()));
    server.publish("0.3.3", archive("0.3.3", key), key);
    assert.equal((await baton(mac, ["update"], server.latestUrl)).status, 0);
    assert.deepEqual(versions(mac), ["0.3.2", "0.3.3"], "once the server exits, the next update removes 0.3.0");
  } finally {
    mcp.kill();
    await server.close();
  }
});

test("a download signed with another key, changed, or signed for another file or version is refused and the old version keeps working", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const signed = archive("0.3.1", key);
  const server = await releaseServer();
  const before = versions(mac);
  try {
    const cases = [
      { what: "another key", publish: () => server.publish("0.3.1", signed, testKey()), why: /The signature is from key [0-9A-F]{16}, not [0-9A-F]{16}/ },
      { what: "changed bytes", publish: () => server.publish("0.3.1", signed, key, { bytes: (b) => Buffer.concat([b, Buffer.from([0])]) }), why: /The signature does not match the file/ },
      { what: "an older version's signature", publish: () => server.publish("0.3.1", signed, key, { signAs: { file: "baton-cli.tar.gz", version: "0.3.0" } }), why: /signed as baton-cli\.tar\.gz 0\.3\.0, not baton-cli\.tar\.gz 0\.3\.1/ },
      { what: "another file", publish: () => server.publish("0.3.1", signed, key, { signAs: { file: "Baton.mcpb", version: "0.3.1" } }), why: /signed as Baton\.mcpb 0\.3\.1/ },
    ];
    for (const c of cases) {
      c.publish();
      const r = await baton(mac, ["update"], server.latestUrl);
      assert.equal(r.status, 1, c.what);
      assert.match(r.err, /^baton: The download isn't signed with Baton's release key, so it may be damaged or not from Baton \(/, c.what);
      assert.match(r.err, c.why, c.what);
      assert.match(r.err, /Nothing was installed\.\n$/, c.what);
      assert.equal((await baton(mac, ["--version"])).out, "0.3.0\n", c.what);
      assert.deepEqual(versions(mac), before, c.what);
      assert.equal((await baton(mac, ["agents"])).status, 0, c.what);
    }

    server.publish("0.3.1", archive("0.3.5", key), key);
    const mislabeled = await baton(mac, ["update"], server.latestUrl);
    assert.equal(mislabeled.status, 1);
    assert.match(mislabeled.err, /baton-cli\.tar\.gz holds baton 0\.3\.5, not 0\.3\.1\. Nothing was installed\./);
    assert.deepEqual(versions(mac), before);
  } finally {
    await server.close();
  }
});

test("offline, the background check stays silent and baton update says it could not connect", { skip }, async () => {
  const mac = installed("0.3.0", testKey());
  checkIsDue(mac);
  const r = await baton(mac, ["agents"]);
  assert.equal(r.status, 0);
  assert.equal(r.err, "");
  await waitFor(() => Date.now() - Date.parse(checked(mac).checkedAt) < 60_000, "the background check to record its attempt");
  const later = await baton(mac, ["agents"]);
  assert.equal(later.err, "");
  assert.equal(later.out, r.out);

  const up = await baton(mac, ["update"]);
  assert.equal(up.status, 1);
  assert.equal(up.err, "baton: baton couldn't reach GitHub. Check your internet connection, then run baton update again.\n");
  assert.equal((await baton(mac, ["--version"])).out, "0.3.0\n");
});

test("baton update names what GitHub sent wrong: no latest.json, unreadable JSON, a missing archive, no CLI entry", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const server = await releaseServer();
  try {
    assert.match((await baton(mac, ["update"], server.latestUrl)).err, /GitHub didn't send Baton's update information \(HTTP 404\)\. Try again later\./);
    for (const body of ["{", "null", "[]", '"0.3.1"', '{"version":"0.3"}', '{"version":"v0.3.1"}', '{"version":"0.3.1","cli":{"url":"file:///etc/passwd","signature":"x"}}', '{"version":"0.3.1","cli":{"url":"https://example.com/a","signature":""}}', '{"version":"0.3.1","cli":"x"}']) {
      server.files.set("/latest.json", body);
      const r = await baton(mac, ["update"], server.latestUrl);
      assert.equal(r.status, 1, body);
      assert.equal(r.err, "baton: GitHub sent update information baton cannot read. Try again later.\n", body);
    }
    server.files.set("/latest.json", JSON.stringify({ version: "0.3.1", platforms: {} }));
    assert.match((await baton(mac, ["update"], server.latestUrl)).err, /Baton 0\.3\.1 on GitHub has no command-line download yet\. Try again later\./);
    server.publish("0.3.1", archive("0.3.1", key), key);
    server.files.delete("/download/v0.3.1/baton-cli.tar.gz");
    assert.match((await baton(mac, ["update"], server.latestUrl)).err, /GitHub didn't send the update file \(HTTP 404\)\. Try again later\./);
    server.files.set("/latest.json", JSON.stringify({ version: "0.2.9", cli: { url: `${server.url}/x`, signature: "x" } }));
    assert.match((await baton(mac, ["update"], server.latestUrl)).out, /◍ baton 0\.3\.0 is up to date\.\n/, "an older release is not a downgrade");
    assert.equal((await baton(mac, ["--version"])).out, "0.3.0\n");
  } finally {
    await server.close();
  }
});

test("with automatic checks off, baton makes no request until baton update is run", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const server = await releaseServer();
  try {
    server.publish("0.3.1", archive("0.3.1", key), key);
    const off = await baton(mac, ["update", "--auto-check", "off"], server.latestUrl);
    assert.equal(off.status, 0, off.err);
    assert.match(off.out.replace(/\s+/g, " "), /▸ update .* – Automatic update checks are off: baton contacts GitHub only when you run baton update\. $/);
    checkIsDue(mac);
    for (const args of [["agents"], ["status"], ["agents", "--json"]]) assert.equal((await baton(mac, args, server.latestUrl)).status, 0);
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(server.requests, [], "no request while automatic checks are off");

    fs.writeFileSync(path.join(mac.dir, "updates.json"), "{not json");
    await baton(mac, ["agents"], server.latestUrl);
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual(server.requests, [], "a damaged setting counts as off");

    for (const bad of ["ON", "", "yes", "1"]) {
      const r = await baton(mac, ["update", "--auto-check", bad], server.latestUrl);
      assert.equal(r.status, 2, bad);
      assert.match(r.err, /--auto-check must be on or off/, bad);
    }
    assert.match((await baton(mac, ["update", "--auto-check", "on"], server.latestUrl)).out, /Automatic update checks are on/);
    await baton(mac, ["agents"], server.latestUrl);
    await waitFor(() => server.requests.length === 1, "the check after turning it on");
  } finally {
    await server.close();
  }
});

test("baton update from a source checkout says how a checkout updates, and asks GitHub nothing", { skip }, async () => {
  const mac = installed("0.3.0", testKey());
  const server = await releaseServer();
  try {
    const fromCheckout = await runAsync(process.execPath, [path.join(ROOT, "bin", "baton.js"), "update"], envOf(mac, server.latestUrl));
    assert.equal(fromCheckout.status, 1);
    assert.match(fromCheckout.err, /runs from a source checkout .*; update it with git pull/);
    assert.deepEqual(server.requests, []);
  } finally {
    await server.close();
  }
});

test("baton update installs the Node.js a new release pins, after checking its SHA-256, and refuses one that does not match", { skip }, async () => {
  const key = testKey();
  const mac = installed("0.3.0", key);
  const server = await releaseServer();
  const next = nodeDist("22.24.0");
  try {
    server.publish("0.3.1", archive("0.3.1", key, { ...next, sha256: "f".repeat(64) }), key);
    server.serveNode(next);
    const wrong = await baton(mac, ["update"], server.latestUrl, server.nodeDist);
    assert.equal(wrong.status, 1);
    assert.match(wrong.err, /The Node\.js 22\.24\.0 download does not match its SHA-256 .*Nothing was installed\./);
    assert.deepEqual(versions(mac), ["0.3.0"]);
    assert.deepEqual(fs.readdirSync(path.join(mac.dir, "node")), ["22.23.2"]);

    server.publish("0.3.1", archive("0.3.1", key, next), key);
    const up = await baton(mac, ["update"], server.latestUrl, server.nodeDist);
    assert.equal(up.status, 0, up.err);
    assert.equal(fs.readlinkSync(path.join(mac.dir, "versions", "0.3.1", "node")), "../../node/22.24.0/bin/node");
    assert.deepEqual(fs.readdirSync(path.join(mac.dir, "node")).sort(), ["22.23.2", "22.24.0"]);
    assert.equal((await baton(mac, ["--version"])).out, "0.3.1\n");
    assert.ok(server.requests.some((r) => r.startsWith("GET /node/v22.24.0/SHASUMS256.txt")));
  } finally {
    await server.close();
  }
});

test("two updates at once both land on the new version, every time", { skip }, async () => {
  const key = testKey();
  const server = await releaseServer();
  try {
    server.publish("0.3.1", archive("0.3.1", key), key);
    for (let round = 0; round < 8; round++) {
      const mac = installed("0.3.0", key);
      const both = await Promise.all([baton(mac, ["update"], server.latestUrl), baton(mac, ["update"], server.latestUrl)]);
      for (const r of both) assert.equal(r.status, 0, `round ${round}: ${r.err}`);
      assert.equal((await baton(mac, ["--version"])).out, "0.3.1\n");
      assert.deepEqual(versions(mac), ["0.3.0", "0.3.1"]);
    }
  } finally {
    await server.close();
  }
});

test("baton setup --agents claude-desktop writes an entry that runs the install's own Node.js", { skip }, async () => {
  const mac = installed("0.3.0", testKey());
  const r = await baton(mac, ["setup", "--agents", "claude-desktop"]);
  assert.equal(r.status, 0, r.err);
  const config = JSON.parse(fs.readFileSync(path.join(mac.home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), "utf8"));
  assert.deepEqual(config.mcpServers.baton, { command: path.join(mac.dir, "current", "node"), args: [path.join(mac.dir, "current", "bin", "baton.js"), "mcp"], env: { BATON_AGENT: "claude-desktop" } });
});

test("a baton command still runs when the install folder cannot be written, and skips the check", { skip }, async () => {
  const server = await releaseServer();
  const mac = installed("0.3.0", testKey());
  checkIsDue(mac);
  fs.chmodSync(mac.dir, 0o555);
  try {
    const r = await baton(mac, ["agents"], server.latestUrl);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.err, "");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(server.requests, []);
  } finally {
    fs.chmodSync(mac.dir, 0o755);
    await server.close();
  }
});

test("release versions compare as numbers, and only MAJOR.MINOR.PATCH counts", () => {
  assert.ok(newer("0.10.0", "0.9.9"));
  assert.ok(newer("1.0.0", "0.99.99"));
  assert.ok(!newer("0.3.0", "0.3.0"));
  assert.ok(!newer("0.2.9", "0.3.0"));
  for (const bad of ["0.3", "v0.4.0", "0.4.0-beta", "", "0.4.0 "]) assert.ok(!newer(bad, "0.3.0"), bad);
  assert.deepEqual(parseRelease({ version: "0.4.0", platforms: {} }), { version: "0.4.0", cli: null });
  assert.deepEqual(parseRelease({ version: "0.4.0", cli: { url: "https://x.test/b", signature: "s", extra: 1 } }), { version: "0.4.0", cli: { url: "https://x.test/b", signature: "s" } });
});

test("BATON_UPDATE_URL must be an http or https URL", () => {
  assert.equal(latestUrl({}), "https://github.com/GA-MO/baton/releases/latest/download/latest.json");
  assert.equal(latestUrl({ BATON_UPDATE_URL: "http://127.0.0.1:1/latest.json" }), "http://127.0.0.1:1/latest.json");
  for (const bad of ["file:///etc/passwd", "ftp://x/latest.json", "latest.json", "http://"]) assert.throws(() => latestUrl({ BATON_UPDATE_URL: bad }), /must be an http or https URL/, bad);
});

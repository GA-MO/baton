// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "./tmp.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = path.join(ROOT, "install.sh");
const skip = process.platform !== "darwin" && "install.sh installs a macOS app";

/** A Baton.app whose node and baton package are this checkout's. @param {string} dir @param {string} version */
function fakeApp(dir, version) {
  const app = path.join(dir, "Baton.app");
  fs.mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents", "Resources"));
  fs.writeFileSync(
    path.join(app, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`,
  );
  fs.writeFileSync(path.join(app, "Contents", "MacOS", "baton"), "#!/bin/sh\n", { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(app, "Contents", "Resources", "node"));
  fs.symlinkSync(ROOT, path.join(app, "Contents", "Resources", "baton"));
  return app;
}

/** A Baton.dmg holding a fake Baton.app of `version`. @param {string} version */
function fakeDmg(version) {
  const dir = fs.realpathSync(tempDir("baton-dmg-"));
  fakeApp(path.join(dir, "src"), version);
  const dmg = path.join(dir, "Baton.dmg");
  const r = spawnSync("hdiutil", ["create", "-quiet", "-fs", "HFS+", "-volname", "Baton", "-srcfolder", path.join(dir, "src"), dmg]);
  assert.equal(r.status, 0, String(r.stderr));
  return dmg;
}

/** A Mac in miniature: a HOME with Claude Code, an Applications folder, and a Chrome that "exists". */
function fakeMac() {
  const dir = fs.realpathSync(tempDir("baton-install-"));
  const mac = { home: path.join(dir, "home"), apps: path.join(dir, "My  Apps"), chrome: path.join(dir, "Google Chrome.app") };
  fs.mkdirSync(path.join(mac.home, ".claude"), { recursive: true });
  fs.mkdirSync(mac.apps);
  fs.mkdirSync(mac.chrome);
  return mac;
}

/** @param {ReturnType<typeof fakeMac>} mac @param {Record<string, string>} env */
function install(mac, env) {
  const r = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", USER: process.env.USER, HOME: mac.home, BATON_APPS_DIR: mac.apps, BATON_CHROME_APP: mac.chrome, BATON_NO_OPEN: "1", BATON_PORT: "9397", ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/**
 * Runs the installed app's executable as node, so its process path is the one install.sh looks for.
 * The shell exits at once, so launchd reaps the process when it ends and no zombie keeps its path.
 * @param {string} app @param {string} code
 */
function runAsBaton(app, code) {
  const exe = path.join(app, "Contents", "MacOS", "baton");
  fs.rmSync(exe);
  fs.copyFileSync(process.execPath, exe, fs.constants.COPYFILE_FICLONE);
  const r = spawnSync("sh", ["-c", '"$0" -e "$1" >/dev/null 2>&1 & echo $!', exe, `${code}; setInterval(() => {}, 1e6)`], { encoding: "utf8" });
  spawnSync("sleep", ["0.5"]);
  return Number(r.stdout.trim());
}

const alive = (/** @type {number} */ pid) => spawnSync("ps", ["-p", String(pid)]).status === 0;
const killHard = (/** @type {number} */ pid) => alive(pid) && process.kill(pid, "SIGKILL");

const version = (/** @type {string} */ app) => /<string>(.*)<\/string>/.exec(fs.readFileSync(path.join(app, "Contents", "Info.plist"), "utf8"))?.[1];
const notMounted = (/** @type {string} */ home) => assert.ok(!spawnSync("mount", { encoding: "utf8" }).stdout.includes(home), "disk image ejected");

test("installs Baton, sets up the agents found and PATH, then changes nothing on a second run", { skip }, () => {
  const mac = fakeMac();
  const dmg = fakeDmg("0.2.0");
  const first = install(mac, { BATON_DMG_URL: `file://${dmg}` });
  assert.equal(first.status, 0, first.out + first.err);
  const app = path.join(mac.apps, "Baton.app");
  assert.equal(version(app), "0.2.0");
  assert.equal(fs.realpathSync(path.join(mac.home, ".claude", "skills", "baton")), fs.realpathSync(path.join(app, "Contents", "Resources", "baton", "skill")));
  assert.ok(!fs.existsSync(path.join(mac.home, ".codex")), "agents not found stay untouched");
  assert.match(fs.readFileSync(path.join(mac.home, ".local", "bin", "baton"), "utf8"), /baton\.js/);
  const zprofile = fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8");
  assert.match(zprofile, /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
  assert.match(first.out, /Three steps are left for you/);
  assert.ok(!fs.existsSync(path.join(mac.home, "Library", "Caches", "baton-install")), "download removed");
  notMounted(mac.home);

  const inode = fs.statSync(app).ino;
  const second = install(mac, { BATON_DMG_URL: `file://${dmg}` });
  assert.equal(second.status, 0, second.out + second.err);
  assert.match(second.out, /Baton 0\.2\.0 is already in/);
  assert.match(second.out, /claude-code\tunchanged/);
  assert.match(second.out, /cli\tunchanged/);
  assert.equal(fs.statSync(app).ino, inode, "app not replaced");
  assert.equal(fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8"), zprofile);
});

test("stops at step 1 with how to get Chrome when Chrome is missing", { skip }, () => {
  const mac = fakeMac();
  const r = install(mac, { BATON_CHROME_APP: path.join(mac.apps, "Google Chrome.app"), BATON_DMG_URL: "file:///nonexistent/Baton.dmg" });
  assert.equal(r.status, 1);
  assert.match(r.err, /Step 1 \(check this Mac\) failed/);
  assert.match(r.err, /Install it from https:\/\/www\.google\.com\/chrome\//);
  assert.deepEqual(fs.readdirSync(mac.apps), []);
});

for (const url of ["file:///nonexistent/Baton.dmg", "not a url", "https://github.invalid/Baton.dmg"]) {
  test(`stops at step 2 with what to do when the download fails (${JSON.stringify(url)})`, { skip }, () => {
    const mac = fakeMac();
    const r = install(mac, { BATON_DMG_URL: url });
    assert.equal(r.status, 1);
    assert.match(r.err, /Step 2 \(download Baton\.dmg\) failed/);
    assert.match(r.err, /Check your internet connection and run this again/);
    assert.deepEqual(fs.readdirSync(mac.apps), []);
    assert.ok(!fs.existsSync(path.join(mac.home, "Library", "Caches", "baton-install")), "partial download removed");
  });
}

test("refuses a relative BATON_APPS_DIR", { skip }, () => {
  const mac = fakeMac();
  const r = install(mac, { BATON_APPS_DIR: "Applications" });
  assert.equal(r.status, 1);
  assert.match(r.err, /BATON_APPS_DIR must be an absolute path/);
});

test("stops at step 5 and keeps the old app when Applications is read-only", { skip }, () => {
  const mac = fakeMac();
  const app = fakeApp(mac.apps, "0.1.0");
  fs.chmodSync(mac.apps, 0o555);
  try {
    const r = install(mac, { BATON_DMG_URL: `file://${fakeDmg("0.2.0")}` });
    assert.equal(r.status, 1);
    assert.match(r.err, /Step 5 \(copy Baton to .*\) failed/);
    assert.match(r.err, /Check that your account can install apps/);
    assert.equal(version(app), "0.1.0");
    notMounted(mac.home);
  } finally {
    fs.chmodSync(mac.apps, 0o755);
  }
});

test("upgrades a running Baton after it quits", { skip }, () => {
  const mac = fakeMac();
  const app = fakeApp(mac.apps, "0.1.0");
  const running = runAsBaton(app, "");
  try {
    assert.ok(alive(running), "stand-in Baton started");
    const r = install(mac, { BATON_DMG_URL: `file://${fakeDmg("0.2.0")}` });
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.out, /Quitting Baton/);
    assert.ok(!alive(running), "Baton quit");
    assert.equal(version(app), "0.2.0");
  } finally {
    killHard(running);
  }
});

test("stops at step 4 and keeps the old app when Baton will not quit", { skip, timeout: 30_000 }, () => {
  const mac = fakeMac();
  const app = fakeApp(mac.apps, "0.1.0");
  const stuck = runAsBaton(app, `process.on("SIGTERM", () => {})`);
  try {
    assert.ok(alive(stuck), "stand-in Baton started");
    const r = install(mac, { BATON_DMG_URL: `file://${fakeDmg("0.2.0")}` });
    assert.equal(r.status, 1);
    assert.match(r.err, /Step 4 \(quit Baton\) failed/);
    assert.match(r.err, /Choose Quit Baton from its menu bar icon, then run this again/);
    assert.equal(version(app), "0.1.0");
    notMounted(mac.home);
    assert.ok(alive(stuck), "the stuck Baton is left running, not killed");
  } finally {
    killHard(stuck);
  }
});

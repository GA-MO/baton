// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cliArchive, installScript, nodeDist, testKey } from "./cli-release.js";
import { tempDir } from "./tmp.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const skip = process.platform !== "darwin" && "install.sh installs on macOS";
const NO_NODE = "/usr/bin:/bin:/usr/sbin:/sbin";
const NO_GITHUB = "http://127.0.0.1:9/latest.json";
const KEY = testKey();
const SCRIPT = installScript(KEY.pubkey);

/** A Mac in miniature: a HOME with Claude Code, an Applications folder, and a Chrome that "exists". */
function fakeMac() {
  const dir = fs.realpathSync(tempDir("baton-install-"));
  const mac = { home: path.join(dir, "home"), apps: path.join(dir, "Applications"), chrome: path.join(dir, "Google Chrome.app") };
  fs.mkdirSync(path.join(mac.home, ".claude"), { recursive: true });
  fs.mkdirSync(mac.apps);
  fs.mkdirSync(mac.chrome);
  return { ...mac, dir: path.join(mac.home, ".local", "share", "baton"), bin: path.join(mac.home, ".local", "bin", "baton") };
}

/** @param {string} version @param {ReturnType<typeof nodeDist>} node */
const release = (version, node) => ({ url: `file://${cliArchive(version, { key: KEY, node })}`, dist: `file://${node.dist}` });

/** @param {ReturnType<typeof fakeMac>} mac @param {{ url: string, dist: string }} from @param {string[]} [args] @param {Record<string, string>} [env] */
function install(mac, from, args = [], env = {}) {
  const r = spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: NO_NODE, USER: process.env.USER, HOME: mac.home, BATON_APPS_DIR: mac.apps, BATON_CHROME_APP: mac.chrome, BATON_PORT: "9397", BATON_UPDATE_URL: NO_GITHUB, BATON_CLI_URL: from.url, BATON_NODE_DIST: from.dist, ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** @param {string} dir */
function snapshotOf(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).sort().map((p) => {
    const file = path.join(dir, p);
    const st = fs.lstatSync(file);
    return `${p} ${st.isSymbolicLink() ? `-> ${fs.readlinkSync(file)}` : st.isDirectory() ? "dir" : st.mtimeMs}`;
  });
}

const nothingInstalled = (/** @type {ReturnType<typeof fakeMac>} */ mac) => {
  assert.ok(!fs.existsSync(path.join(mac.home, ".local")), "no ~/.local");
  assert.ok(!fs.existsSync(path.join(mac.home, ".claude", "skills")), "no skill link");
  assert.ok(!fs.existsSync(path.join(mac.home, ".zprofile")), "no ~/.zprofile");
  assert.ok(!fs.existsSync(path.join(mac.home, "Library", "Caches", "baton-install")), "download removed");
};

test("installs baton and its own Node.js with no Node.js on PATH, links the agents through current, then changes nothing on a second run", { skip }, () => {
  const mac = fakeMac();
  const node = nodeDist("22.23.2");
  const from = release("0.3.0", node);
  const first = install(mac, from);
  assert.equal(first.status, 0, first.out + first.err);
  assert.equal(fs.readlinkSync(path.join(mac.dir, "current")), "versions/0.3.0");
  assert.equal(fs.readlinkSync(path.join(mac.dir, "versions", "0.3.0", "node")), "../../node/22.23.2/bin/node");
  assert.deepEqual(fs.readdirSync(path.join(mac.dir, "node", "22.23.2")).sort(), ["LICENSE", "bin"]);
  assert.equal(fs.readlinkSync(path.join(mac.home, ".claude", "skills", "baton")), path.join(mac.dir, "current", "skill"));
  const wrapper = fs.readFileSync(mac.bin, "utf8");
  assert.ok(wrapper.includes(`exec '${path.join(mac.dir, "current", "node")}' '${path.join(mac.dir, "current", "bin", "baton.js")}' "$@"`), wrapper);
  assert.match(first.out, /Downloading Node\.js 22\.23\.2 from file:/);
  assert.match(first.out, /Installed baton 0\.3\.0 in /);
  assert.match(first.out, /baton 0\.3\.0 is installed in .*\.local\/share\/baton\./);
  assert.match(first.out, /==> baton doctor --fix\n\n {2}◍ {2}B A T O N {3}▸ doctor/);
  assert.match(first.out.replace(/\s+/g, " "), /◍ Nothing is missing that baton needs\. Fixed Command, Claude Code, PATH\. ↳ Quit and reopen your terminal and your agent to load Baton\. $/, "doctor --fix links the agents, writes the command, adds PATH, says to reopen the terminal, and the install ends with its result");
  assert.match(first.out, /–  Sign-ins +none imported\n +↳ to turn it on:\n +baton import --only github\.com\n/);
  assert.doesNotMatch(first.out, /==> baton (agents|status)/);
  assert.match(fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8"), /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
  assert.ok(!fs.existsSync(path.join(mac.home, "Library", "Caches", "baton-install")), "download removed");
  assert.equal(spawnSync(mac.bin, ["--version"], { encoding: "utf8", env: { PATH: NO_NODE, HOME: mac.home } }).stdout, "0.3.0\n");

  const before = [...snapshotOf(path.join(mac.home, ".local")), ...snapshotOf(path.join(mac.home, ".claude")), fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8")];
  const second = install(mac, from, ["--cli"]);
  assert.equal(second.status, 0, second.out + second.err);
  assert.match(second.out, /Node\.js 22\.23\.2 is already in /);
  assert.match(second.out, /baton 0\.3\.0 is already in /);
  assert.doesNotMatch(second.out, /Fixed /, "nothing to fix the second time");
  assert.match(second.out, /✔  Claude Code +linked\n/);
  assert.match(second.out, /✔  Command +runs this baton\n/);
  assert.deepEqual([...snapshotOf(path.join(mac.home, ".local")), ...snapshotOf(path.join(mac.home, ".claude")), fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8")], before);
});

test("a newer release switches current, keeps the version it replaced and its Node.js, and removes what nothing uses", { skip }, () => {
  const mac = fakeMac();
  const [old, next] = [nodeDist("22.23.2"), nodeDist("22.24.0")];
  for (const [v, node] of /** @type {const} */ ([["0.3.0", old], ["0.3.1", old], ["0.3.2", next]])) {
    const r = install(mac, release(v, node));
    assert.equal(r.status, 0, r.out + r.err);
  }
  assert.equal(fs.readlinkSync(path.join(mac.dir, "current")), "versions/0.3.2");
  assert.deepEqual(fs.readdirSync(path.join(mac.dir, "versions")).sort(), ["0.3.1", "0.3.2"]);
  assert.deepEqual(fs.readdirSync(path.join(mac.dir, "node")).sort(), ["22.23.2", "22.24.0"], "0.3.1 still runs on 22.23.2");
  const r = install(mac, release("0.3.3", next));
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(fs.readdirSync(path.join(mac.dir, "versions")).sort(), ["0.3.2", "0.3.3"]);
  assert.deepEqual(fs.readdirSync(path.join(mac.dir, "node")), ["22.24.0"]);
  assert.match(fs.readFileSync(mac.bin, "utf8"), /current\/node/);
});

test("a newer install removes staging folders an interrupted install left, and keeps one whose install still runs", { skip }, () => {
  const mac = fakeMac();
  const node = nodeDist("22.23.2");
  assert.equal(install(mac, release("0.3.0", node)).status, 0);
  const gone = spawnSync("/usr/bin/true").pid;
  const left = [path.join(mac.dir, "versions", `.0.3.1-${gone}`), path.join(mac.dir, "node", `.22.23.2-${gone}`)];
  const running = path.join(mac.dir, "versions", `.0.3.1-${process.pid}`);
  for (const dir of [...left, running]) fs.mkdirSync(dir);
  const r = install(mac, release("0.3.1", node));
  assert.equal(r.status, 0, r.out + r.err);
  for (const dir of left) assert.ok(!fs.existsSync(dir), dir);
  assert.ok(fs.existsSync(running), "a staging folder whose process runs stays");
});

test("stops at step 4 and installs nothing when the Node.js download does not match the pinned or the listed SHA-256", { skip }, () => {
  const node = nodeDist("22.23.2");
  for (const [what, pin, listed] of [
    ["another pin", "f".repeat(64), node.sha256],
    ["another listing", node.sha256, "e".repeat(64)],
  ]) {
    const mac = fakeMac();
    fs.writeFileSync(path.join(node.dist, "v22.23.2", "SHASUMS256.txt"), `${listed}  node-v22.23.2-darwin-arm64.tar.gz\n`);
    const r = install(mac, { url: `file://${cliArchive("0.3.0", { key: KEY, node: { version: "22.23.2", sha256: pin } })}`, dist: `file://${node.dist}` });
    assert.equal(r.status, 1, what);
    assert.match(r.err, /Step 4 \(download Node\.js 22\.23\.2\) failed/, what);
    assert.match(r.err, /The Node\.js download does not match its SHA-256 .*Nothing was installed\./, what);
    nothingInstalled(mac);
  }
});

test("moves the skill, the baton command and Claude Desktop's entry from an old Baton.app to this baton, and leaves Baton.app where it is", { skip }, () => {
  const mac = fakeMac();
  const app = path.join(mac.apps, "Baton.app");
  const appBaton = path.join(app, "Contents", "Resources", "baton");
  fs.mkdirSync(path.join(appBaton, "skill"), { recursive: true });
  fs.writeFileSync(path.join(appBaton, "skill", "SKILL.md"), "---\nname: baton\n---\n");
  fs.mkdirSync(path.join(mac.home, ".claude", "skills"));
  fs.symlinkSync(path.join(appBaton, "skill"), path.join(mac.home, ".claude", "skills", "baton"));
  fs.mkdirSync(path.dirname(mac.bin), { recursive: true });
  fs.writeFileSync(mac.bin, `#!/bin/sh\n# Written by \`baton setup --cli\`; run it again to update this file.\nexec '${app}/Contents/Resources/node' '${appBaton}/bin/baton.js' "$@"\n`, { mode: 0o755 });
  const desktop = path.join(mac.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: { baton: { command: `${app}/Contents/Resources/node`, args: [`${appBaton}/bin/baton.js`, "mcp"], env: { BATON_AGENT: "claude-desktop" } }, other: { command: "x" } } }));

  const r = install(mac, release("0.3.0", nodeDist("22.23.2")));
  assert.equal(r.status, 0, r.out + r.err);
  assert.equal(fs.readlinkSync(path.join(mac.home, ".claude", "skills", "baton")), path.join(mac.dir, "current", "skill"));
  assert.ok(fs.readFileSync(mac.bin, "utf8").includes(`exec '${path.join(mac.dir, "current", "node")}' `));
  const servers = JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers;
  assert.deepEqual(servers.baton, { command: path.join(mac.dir, "current", "node"), args: [path.join(mac.dir, "current", "bin", "baton.js"), "mcp"], env: { BATON_AGENT: "claude-desktop" } });
  assert.deepEqual(servers.other, { command: "x" });
  assert.ok(fs.existsSync(app), "Baton.app is left in place");
  assert.match(r.out, /Baton\.app in .* is no longer updated, and your agents now use this baton\./);
});

test("stops at step 1 with how to get Chrome when Chrome is missing", { skip }, () => {
  const mac = fakeMac();
  const r = install(mac, release("0.3.0", nodeDist("22.23.2")), [], { BATON_CHROME_APP: path.join(mac.apps, "Google Chrome.app") });
  assert.equal(r.status, 1);
  assert.match(r.err, /Step 1 \(check this Mac\) failed/);
  assert.match(r.err, /Install it from https:\/\/www\.google\.com\/chrome\//);
  nothingInstalled(mac);
});

test("stops at step 2 or 3 and leaves nothing behind when the download is missing or not a baton archive", { skip }, () => {
  const mac = fakeMac();
  const dist = `file://${nodeDist("22.23.2").dist}`;
  for (const url of ["file:///nonexistent/baton-cli.tar.gz", "not a url", "https://github.invalid/baton-cli.tar.gz"]) {
    const missing = install(mac, { url, dist });
    assert.equal(missing.status, 1, url);
    assert.match(missing.err, /Step 2 \(download baton-cli\.tar\.gz\) failed/, url);
    assert.match(missing.err, /Check your internet connection and run this again/, url);
    nothingInstalled(mac);
  }
  const junk = path.join(fs.realpathSync(tempDir("baton-junk-")), "baton-cli.tar.gz");
  fs.writeFileSync(junk, "not a tarball");
  fs.writeFileSync(`${junk}.sig`, "not a signature");
  const bad = install(mac, { url: `file://${junk}`, dist });
  assert.equal(bad.status, 1);
  assert.match(bad.err, /Step 3 \(unpack baton-cli\.tar\.gz\) failed/);
  nothingInstalled(mac);
});

test("an unknown option stops before doing anything, and --cli is accepted", { skip }, () => {
  const mac = fakeMac();
  for (const args of [["--cli", "--cli"], ["--app"], [""], ["cli"]]) {
    const r = install(mac, release("0.3.0", nodeDist("22.23.2")), args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.err, /unknown option/);
  }
  nothingInstalled(mac);
});

test("stops at step 5 and installs nothing when baton-cli.tar.gz is not signed with the release key install.sh carries", { skip }, () => {
  const node = nodeDist("22.23.2");
  const dist = `file://${node.dist}`;
  const tampered = cliArchive("0.3.0", { key: KEY, node });
  fs.appendFileSync(tampered, Buffer.from([0]));
  const cases = [
    { what: "another key", archive: cliArchive("0.3.0", { key: KEY, node, signWith: testKey() }), why: /\(it is signed with another key\)/ },
    { what: "an archive that ships its own key and is signed with it", archive: cliArchive("0.3.0", { key: testKey(), node }), why: /\(it is signed with another key\)/ },
    { what: "changed bytes", archive: tampered, why: /\(the signature does not match the file\)/ },
    { what: "an older version's signature", archive: cliArchive("0.3.0", { key: KEY, node, signAs: { file: "baton-cli.tar.gz", version: "0.2.9" } }), why: /\(it is signed as timestamp:\d+\tfile:baton-cli\.tar\.gz\tversion:0\.2\.9, not baton-cli\.tar\.gz 0\.3\.0\)/ },
    { what: "another file", archive: cliArchive("0.3.0", { key: KEY, node, signAs: { file: "Baton.mcpb", version: "0.3.0" } }), why: /signed as .*file:Baton\.mcpb/ },
    { what: "a damaged signature", archive: cliArchive("0.3.0", { key: KEY, node }), sig: "bm90IGEgc2lnbmF0dXJl", why: /\(the signature is not a minisign signature\)/ },
  ];
  for (const c of cases) {
    if (c.sig) fs.writeFileSync(`${c.archive}.sig`, c.sig);
    const mac = fakeMac();
    const r = install(mac, { url: `file://${c.archive}`, dist });
    assert.equal(r.status, 1, c.what);
    assert.match(r.err, /Step 5 \(check the signature of baton-cli\.tar\.gz\) failed\.\nbaton-cli\.tar\.gz isn't signed with Baton's release key, so it may be damaged or not from Baton \(/, c.what);
    assert.match(r.err, c.why, c.what);
    assert.match(r.err, /Nothing was installed\.\n$/, c.what);
    nothingInstalled(mac);
  }
  const unsigned = cliArchive("0.3.0", { key: KEY, node });
  fs.rmSync(`${unsigned}.sig`);
  const mac = fakeMac();
  const r = install(mac, { url: `file://${unsigned}`, dist });
  assert.equal(r.status, 1);
  assert.match(r.err, /Step 2 \(download baton-cli\.tar\.gz\) failed\.\nCould not download .*baton-cli\.tar\.gz\.sig, the signature that shows the download is Baton's\./);
  nothingInstalled(mac);
});

/** @param {ReturnType<typeof fakeMac>} mac @param {string[]} args @param {Record<string, string>} [env] */
function doctor(mac, args, env = {}) {
  const r = spawnSync(mac.bin, ["doctor", "--apps-dir", mac.apps, "--chrome-app", mac.chrome, "--chrome-dir", path.join(mac.home, "Chrome"), ...args], {
    encoding: "utf8",
    env: { PATH: NO_NODE, USER: process.env.USER, HOME: mac.home, BATON_PORT: "9397", BATON_UPDATE_URL: NO_GITHUB, ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

/** @param {ReturnType<typeof doctor>} r */
const rows = (r) => Object.fromEntries(r.json().checks.map((/** @type {any} */ c) => [c.id, c]));

test("baton doctor passes every check on a complete install, and changes nothing", { skip }, () => {
  const mac = fakeMac();
  assert.equal(install(mac, release("0.3.0", nodeDist("22.23.2"))).status, 0);
  fs.mkdirSync(path.join(mac.home, "Chrome", "Default"), { recursive: true });
  const before = [...snapshotOf(path.join(mac.home, ".local")), ...snapshotOf(path.join(mac.home, ".claude")), fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8")];
  const r = doctor(mac, ["--json"]);
  assert.equal(r.status, 0, r.out + r.err);
  const report = r.json();
  assert.equal(report.ok, true);
  assert.deepEqual(report.fixed, []);
  assert.deepEqual(
    report.checks.map((/** @type {any} */ c) => [c.id, c.status]),
    [["chrome", "pass"], ["install", "pass"], ["command", "pass"], ["skill:claude-code", "pass"], ["path", "pass"], ["port", "pass"], ["chrome-profiles", "pass"], ["sign-ins", "off"]],
  );
  assert.equal(rows(r)["sign-ins"].command, "baton import --only github.com");
  const text = doctor(mac, []);
  assert.equal(text.status, 0);
  assert.match(text.out, /✔  Google Chrome +in \S+\n/);
  assert.match(text.out, /\n {2}◍ Nothing is missing that baton needs\.\n\n$/);
  assert.deepEqual([...snapshotOf(path.join(mac.home, ".local")), ...snapshotOf(path.join(mac.home, ".claude")), fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8")], before);
});

test("baton doctor names each broken part with its fix, and --fix repairs baton's own parts so a second run passes", { skip }, async () => {
  const mac = fakeMac();
  assert.equal(install(mac, release("0.3.0", nodeDist("22.23.2"))).status, 0);
  fs.mkdirSync(path.join(mac.home, "Chrome", "Default"), { recursive: true });
  fs.rmSync(path.join(mac.home, ".claude", "skills", "baton"));
  fs.rmSync(path.join(mac.home, ".zprofile"));
  fs.mkdirSync(path.join(mac.apps, "Claude.app"));
  const desktop = path.join(mac.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: { baton: { command: path.join(mac.apps, "Baton.app/Contents/Resources/node"), args: [path.join(mac.apps, "Baton.app/Contents/Resources/baton/bin/baton.js"), "mcp"], env: { BATON_AGENT: "claude-desktop" } } } }));
  const holder = net.createServer().listen(9396, "127.0.0.1");
  await new Promise((r) => holder.once("listening", r));
  try {
    const broken = doctor(mac, ["--json", "--chrome-app", path.join(mac.apps, "Google Chrome.app")], { BATON_PORT: "9396" });
    assert.equal(broken.status, 1);
    const b = rows(broken);
    assert.equal(broken.json().ok, false);
    assert.deepEqual(b["skill:claude-code"], { id: "skill:claude-code", status: "fail", detail: "Claude Code has no baton skill at ~/.claude/skills/baton", fix: "baton doctor --fix links it to this baton", command: "baton doctor --fix", auto: true });
    assert.equal(b["claude-desktop"].detail, `Claude Desktop's Baton entry starts ${path.join(mac.apps, "Baton.app/Contents/Resources/node")}, which does not exist`);
    assert.equal(b["claude-desktop"].auto, true);
    assert.match(b.path.detail, /~\/\.local\/bin is not on your PATH/);
    assert.equal(b.path.auto, true);
    assert.deepEqual([b.chrome.status, b.chrome.auto, b.chrome.command], ["fail", false, "open https://www.google.com/chrome/"]);
    assert.match(b.port.detail, new RegExp(`^Port 9396 is in use by node \\(pid ${process.pid}\\), so the agent Chrome cannot start$`));
    assert.equal(b.port.auto, false);
    const text = doctor(mac, ["--chrome-app", path.join(mac.apps, "Google Chrome.app")], { BATON_PORT: "9396" });
    assert.match(text.out, /✘  Google Chrome +not found in \S+\n +↳ Install Google Chrome from https:\/\/www\.google\.com\/chrome\/\n +open https:\/\/www\.google\.com\/chrome\/\n/);
    assert.match(text.out.replace(/\s+/g, " "), /◍ 5 of \d+ checks want attention — the arrows above say what to do\. baton doctor --fix fixes 3 of them\. $/);

    const fixed = doctor(mac, ["--json", "--fix"]);
    assert.equal(fixed.status, 0, fixed.out);
    assert.deepEqual(fixed.json().fixed, ["skill:claude-code", "claude-desktop", "path"]);
    assert.deepEqual(fixed.json().restart, ["Claude Desktop", "your terminal and your agent"]);
    assert.equal(doctor(mac, ["--json"]).json().ok, true, "a second run passes");
    assert.equal(fs.readlinkSync(path.join(mac.home, ".claude", "skills", "baton")), path.join(mac.dir, "current", "skill"));
    assert.deepEqual(JSON.parse(fs.readFileSync(desktop, "utf8")).mcpServers.baton.args, [path.join(mac.dir, "current", "bin", "baton.js"), "mcp"]);
    const text2 = doctor(mac, ["--fix"]);
    assert.doesNotMatch(text2.out, /^fixed/m, "--fix with nothing broken fixes nothing");
  } finally {
    holder.close();
  }
});

test("baton doctor --fix leaves what is not baton's alone and says what to move", { skip }, () => {
  const mac = fakeMac();
  assert.equal(install(mac, release("0.3.0", nodeDist("22.23.2"))).status, 0);
  const skill = path.join(mac.home, ".claude", "skills", "baton");
  fs.rmSync(skill);
  fs.mkdirSync(skill);
  fs.writeFileSync(path.join(skill, "SKILL.md"), "mine\n");
  const r = doctor(mac, ["--json", "--fix"]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.json().fixed, []);
  assert.deepEqual(rows(r)["skill:claude-code"], { id: "skill:claude-code", status: "fail", detail: "~/.claude/skills/baton is not baton's skill", fix: "Move it aside or fix it, then run baton doctor --fix", command: null, auto: false });
  assert.equal(fs.readFileSync(path.join(skill, "SKILL.md"), "utf8"), "mine\n");
});

test("baton doctor says how to give Full Disk Access when it cannot read Chrome's profiles: broken in any terminal, optional in Claude Desktop", { skip }, () => {
  const mac = fakeMac();
  assert.equal(install(mac, release("0.3.0", nodeDist("22.23.2"))).status, 0);
  const chrome = path.join(mac.home, "Chrome");
  fs.mkdirSync(chrome);
  fs.chmodSync(chrome, 0o000);
  try {
    const settings = 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"';
    /** @param {string} app */
    const denied = (app) => `macOS does not let ${app} read Google Chrome's profiles in ${chrome}. Give ${app} Full Disk Access: run ${settings}, turn on ${app}, then quit and reopen it`;
    /** @param {string} app */
    const broken = (app) => ({ id: "chrome-profiles", status: "fail", detail: `${denied(app)}. baton import needs it`, fix: `In System Settings, Privacy & Security, Full Disk Access, turn on ${app}, then quit and reopen it`, command: settings, auto: false });
    const terminals = [
      { what: "Terminal", env: { __CFBundleIdentifier: "com.apple.Terminal", TERM_PROGRAM: "Apple_Terminal" }, app: "Terminal" },
      { what: "Claude Code's CLI inside Terminal", env: { __CFBundleIdentifier: "com.apple.Terminal", TERM_PROGRAM: "Apple_Terminal", CLAUDECODE: "1" }, app: "Terminal" },
      { what: "no bundle id, a terminal named by TERM_PROGRAM", env: { TERM_PROGRAM: "iTerm.app" }, app: "iTerm" },
      { what: "no bundle id and no TERM_PROGRAM, as over ssh", env: {}, app: "the app you run baton in" },
    ];
    for (const t of terminals) {
      const r = doctor(mac, ["--json"], t.env);
      assert.equal(r.status, 1, `${t.what}: where the user imports, it is broken`);
      assert.deepEqual(rows(r)["chrome-profiles"], broken(t.app), t.what);
    }
    const inClaude = doctor(mac, ["--json"], { __CFBundleIdentifier: "com.anthropic.claudefordesktop", CLAUDECODE: "1" });
    assert.equal(inClaude.status, 0, "in Claude Desktop's shell it is an optional part");
    const row = rows(inClaude)["chrome-profiles"];
    assert.equal(row.status, "off");
    assert.equal(row.command, settings);
    assert.match(row.detail, /^macOS does not let (\S.*) read Google Chrome's profiles in .*\. Only listing your profiles and sites from \1 needs it\. Run baton import yourself in a terminal that has Full Disk Access: from one without it, every Chrome file is unreadable$/);
  } finally {
    fs.chmodSync(chrome, 0o700);
  }
});

test("baton doctor --fix adds the PATH line once, and names what overrides it when a new zsh still lacks ~/.local/bin", { skip }, () => {
  const mac = fakeMac();
  assert.equal(install(mac, release("0.3.0", nodeDist("22.23.2"))).status, 0);
  fs.writeFileSync(path.join(mac.home, ".zshrc"), "export PATH=/usr/bin:/bin\n");
  const zprofile = fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8");
  const r = doctor(mac, ["--json", "--fix"]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.json().fixed, []);
  assert.deepEqual(rows(r).path, { id: "path", status: "fail", detail: "~/.zprofile adds ~/.local/bin to PATH, but a new zsh still does not have it", fix: "Look for a line in ~/.zshrc, ~/.zprofile or ~/.zlogin that sets PATH after it, and add ~/.local/bin there", command: "grep -sn PATH ~/.zprofile ~/.zshrc ~/.zlogin", auto: false });
  assert.equal(fs.readFileSync(path.join(mac.home, ".zprofile"), "utf8"), zprofile, "no second PATH line");
});

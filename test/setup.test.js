// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { platform } from "../src/platform/index.js";
import { baton } from "./cli-helper.js";
import { POSIX_MODES, tempDir } from "./tmp.js";

const SKILL_DIR = fileURLToPath(new URL("../skill", import.meta.url));
const [COMMAND_FILE] = platform.commandFiles;
const COMMAND = COMMAND_FILE.name;
const MARK = "# Written by `baton setup --cli`; run it again to update this file.";
/** @param {string[]} parts */
const shown = (...parts) => path.join("~", ...parts);
/** @param {string} file */
const linkOf = (file) => path.resolve(path.dirname(file), fs.readlinkSync(file));
/** @param {string} target @param {string} file */
const linkDir = (target, file) => fs.symlinkSync(target, file, "junction");
const GONE = path.join(tempDir("baton-gone-"), "baton.app", "skill");

/** A throwaway HOME with the given agent config dirs. @param {string[]} roots */
function fakeHome(...roots) {
  const home = fs.realpathSync(tempDir("baton-home-"));
  for (const r of roots) fs.mkdirSync(path.join(home, r));
  return home;
}

/** An applications folder without Claude.app, so the Mac's own apps do not count. */
const NO_APPS = tempDir("baton-apps-");

/** @param {string} home @param {string[]} args */
const cli = (home, ...args) => {
  const r = baton([...args, "--home-dir", home, ...(args.includes("--apps-dir") ? [] : ["--apps-dir", NO_APPS]), "--json"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.json();
};

/** Every file under `dir` with what it is, for before/after comparison. @param {string} dir */
function tree(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((e) => {
      const f = path.join(e.parentPath, e.name);
      const st = fs.lstatSync(f);
      return `${path.relative(dir, f)} ${st.isSymbolicLink() ? `-> ${fs.readlinkSync(f)}` : st.isFile() ? fs.readFileSync(f, "utf8") : "dir"} ${st.ino} ${st.mtimeMs}`;
    })
    .sort();
}

test("agents reports which agents exist and whether the skill is linked", () => {
  const home = fakeHome(".claude", ".cursor");
  assert.deepEqual(cli(home, "agents"), [
    { id: "claude-code", name: "Claude Code", kind: "skill", detected: true, installed: false, path: shown(".claude", "skills", "baton"), target: null, via: null },
    { id: "codex", name: "Codex", kind: "skill", detected: false, installed: false, path: shown(".codex", "skills", "baton"), target: null, via: null },
    { id: "cursor", name: "Grok Build", kind: "skill", detected: true, installed: false, path: shown(".cursor", "skills", "baton"), target: null, via: null },
    { id: "grok", name: "Grok Build CLI", kind: "skill", detected: false, installed: false, path: shown(".grok", "skills", "baton"), target: null, via: null },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      kind: "mcp",
      detected: false,
      installed: false,
      path: shown(platform.claudeDesktop.support, "claude_desktop_config.json"),
      target: null,
      via: null,
    },
  ]);
});

test("a link to another baton skill copy, such as an older install's, counts as installed and says where it points", () => {
  const home = fakeHome(".claude", ".codex", ".cursor");
  const appCopy = fs.realpathSync(tempDir("baton-baton-app-"));
  fs.copyFileSync(path.join(SKILL_DIR, "SKILL.md"), path.join(appCopy, "SKILL.md"));
  const other = fs.realpathSync(tempDir("baton-other-skill-"));
  fs.writeFileSync(path.join(other, "SKILL.md"), "---\nname: someone-else\n---\n");
  for (const [root, target] of [[".claude", appCopy], [".codex", other], [".cursor", GONE]]) {
    fs.mkdirSync(path.join(home, root, "skills"), { recursive: true });
    linkDir(target, path.join(home, root, "skills", "baton"));
  }
  assert.deepEqual(
    cli(home, "agents").map((/** @type {any} */ a) => [a.id, a.installed, a.target]),
    [["claude-code", true, appCopy], ["codex", false, other], ["cursor", false, GONE], ["grok", false, null], ["claude-desktop", false, null]],
  );
});

test("setup links the skill into every detected agent, writes a working wrapper, and a second run changes nothing", () => {
  const home = fakeHome(".claude", ".cursor");
  assert.deepEqual(cli(home, "setup", "--cli"), {
    agents: [
      { id: "claude-code", kind: "skill", path: shown(".claude", "skills", "baton"), result: "installed", restart: null },
      { id: "cursor", kind: "skill", path: shown(".cursor", "skills", "baton"), result: "installed", restart: null },
    ],
    cli: { path: shown(".local", "bin", COMMAND), result: "installed" },
  });
  for (const root of [".claude", ".cursor"]) assert.equal(linkOf(path.join(home, root, "skills", "baton")), SKILL_DIR);
  assert.equal(fs.existsSync(path.join(home, ".codex")), false, "an agent that is not installed is left alone");
  assert.deepEqual(cli(home, "agents").map((/** @type {any} */ a) => a.installed), [true, false, true, false, false]);

  const wrapper = path.join(home, ".local", "bin", COMMAND);
  // Node starts a .cmd only through cmd.exe, which needs the path quoted.
  const viaCmd = platform.id === "win32";
  const ran = spawnSync(viaCmd ? `"${wrapper}"` : wrapper, ["help"], { encoding: "utf8", shell: viaCmd, env: { ...process.env, BATON_HOME: path.join(home, "baton-home") } });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /drive your own local Google Chrome[\s\S]*baton help <command> for details/);

  const before = tree(home);
  const again = cli(home, "setup", "--cli");
  assert.deepEqual([...again.agents.map((/** @type {any} */ a) => a.result), again.cli.result], ["unchanged", "unchanged", "unchanged"]);
  assert.deepEqual(tree(home), before);
});

test("setup never replaces what it did not create, and reports each as a conflict", () => {
  const home = fakeHome(".claude", ".codex", ".cursor");
  fs.mkdirSync(path.join(home, ".codex", "skills", "baton"), { recursive: true });
  fs.writeFileSync(path.join(home, ".codex", "skills", "baton", "SKILL.md"), "---\nname: mine\n---\n");
  const elsewhere = tempDir("baton-other-skill-");
  fs.writeFileSync(path.join(elsewhere, "SKILL.md"), "---\nname: something-else\n---\n");
  fs.mkdirSync(path.join(home, ".claude", "skills"));
  linkDir(elsewhere, path.join(home, ".claude", "skills", "baton"));
  fs.mkdirSync(path.join(home, ".cursor", "skills"));
  fs.writeFileSync(path.join(home, ".cursor", "skills", "baton"), "a file");
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "bin", COMMAND), "#!/bin/sh\necho my own baton\n", { mode: 0o755 });
  const before = tree(home);

  const r = cli(home, "setup", "--cli");
  assert.deepEqual([...r.agents.map((/** @type {any} */ a) => a.result), r.cli.result], ["conflict", "conflict", "conflict", "conflict"]);
  assert.deepEqual(tree(home), before);
});

test("setup and doctor name the command file that is someone else's, which on Windows may be the Git Bash one", () => {
  const home = fakeHome();
  const theirs = platform.commandFiles.at(-1)?.name ?? COMMAND;
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "bin", theirs), "#!/bin/sh\necho my own baton\n");
  const before = tree(home);
  assert.deepEqual(cli(home, "setup", "--cli").cli, { path: shown(".local", "bin", theirs), result: "conflict" });
  assert.deepEqual(tree(home), before, "no file of the command is written while one is someone else's");
  const doctor = baton(["doctor", "--json", "--home-dir", home, "--apps-dir", NO_APPS, "--chrome-app", NO_APPS, "--chrome-dir", path.join(home, "Chrome")]).json();
  assert.match(doctor.checks.find((/** @type {any} */ c) => c.id === "command").detail, new RegExp(`${theirs.replace(".", "\\.")} is not baton's command`));
});

test("a wrapper the user linked in from elsewhere is theirs, even when it looks like baton's", () => {
  const home = fakeHome();
  const dotfiles = tempDir("baton-dotfiles-");
  fs.writeFileSync(path.join(dotfiles, COMMAND), COMMAND_FILE.text("/old/node", "/old/baton.js", MARK, path.join(home, ".local", "bin")));
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.symlinkSync(path.join(dotfiles, COMMAND), path.join(home, ".local", "bin", COMMAND));
  const before = [tree(home), tree(dotfiles)];
  assert.equal(cli(home, "setup", "--cli").cli.result, "conflict");
  assert.deepEqual([tree(home), tree(dotfiles)], before);
});

test("setup replaces its own stale installs: a dangling link, a link to another baton copy, an older wrapper", () => {
  const home = fakeHome(".claude", ".codex");
  const oldCopy = tempDir("baton-old-app-");
  fs.copyFileSync(path.join(SKILL_DIR, "SKILL.md"), path.join(oldCopy, "SKILL.md"));
  fs.mkdirSync(path.join(home, ".claude", "skills"));
  linkDir(GONE, path.join(home, ".claude", "skills", "baton"));
  fs.mkdirSync(path.join(home, ".codex", "skills"));
  linkDir(oldCopy, path.join(home, ".codex", "skills", "baton"));
  const wrapper = path.join(home, ".local", "bin", COMMAND);
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, COMMAND_FILE.text("/old/node", "/old/baton.js", MARK, path.join(home, ".local", "bin")));

  const r = cli(home, "setup", "--cli");
  assert.deepEqual([...r.agents.map((/** @type {any} */ a) => a.result), r.cli.result], ["installed", "installed", "installed"]);
  for (const root of [".claude", ".codex"]) assert.equal(linkOf(path.join(home, root, "skills", "baton")), SKILL_DIR);
  assert.doesNotMatch(fs.readFileSync(wrapper, "utf8"), /\/old\//);
});

test("setup --agents installs exactly the named agents and refuses unknown ones", () => {
  const home = fakeHome(".claude", ".cursor");
  const r = cli(home, "setup", "--agents", "codex");
  assert.deepEqual(r, { agents: [{ id: "codex", kind: "skill", path: shown(".codex", "skills", "baton"), result: "installed", restart: null }], cli: null });
  assert.equal(fs.existsSync(path.join(home, ".claude", "skills")), false);
  const bad = baton(["setup", "--agents", "claude-code,vim", "--home-dir", home, "--json"]);
  assert.equal(bad.status, 2);
  assert.equal(bad.json().error.code, "usage");
});

const DESKTOP = platform.claudeDesktop.support;
const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));
const ENTRY = { command: process.execPath, args: [BIN, "mcp"], env: { BATON_AGENT: "claude-desktop" } };
/** An applications folder with a Claude.app in it. */
function appsWithClaude() {
  const apps = tempDir("baton-apps-");
  fs.mkdirSync(path.join(apps, platform.claudeDesktop.app));
  return apps;
}
/** @param {string} home */
const desktopConfig = (home) => path.join(home, DESKTOP, "claude_desktop_config.json");

test("Claude Desktop is found by its app, and setup adds Baton's server even before Desktop ever ran", () => {
  const home = fakeHome();
  const apps = appsWithClaude();
  assert.deepEqual(
    cli(home, "agents", "--apps-dir", apps).map((/** @type {any} */ a) => [a.id, a.detected]),
    [["claude-code", false], ["codex", false], ["cursor", false], ["grok", false], ["claude-desktop", true]],
  );
  const r = cli(home, "setup", "--apps-dir", apps);
  assert.deepEqual(r.agents, [{ id: "claude-desktop", kind: "mcp", path: shown(DESKTOP, "claude_desktop_config.json"), result: "installed", restart: "Claude Desktop" }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(desktopConfig(home), "utf8")), { mcpServers: { baton: ENTRY } });
  assert.equal(fs.existsSync(`${desktopConfig(home)}.baton-backup`), false, "there was nothing to back up");
  const listed = cli(home, "agents", "--apps-dir", apps).at(-1);
  assert.deepEqual([listed.installed, listed.via], [true, "config"]);
});

test("setup keeps every other key and server in Claude Desktop's config, backs it up once, and a second run changes nothing", () => {
  const home = fakeHome();
  fs.mkdirSync(path.join(home, DESKTOP), { recursive: true });
  const original = {
    globalShortcut: "Alt+Space",
    mcpServers: { files: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/x"] } },
    preferences: { sidebarMode: "chat" },
  };
  const originalText = JSON.stringify(original, null, 4);
  fs.writeFileSync(desktopConfig(home), originalText, { mode: 0o600 });

  assert.equal(cli(home, "setup", "--agents", "claude-desktop").agents[0].result, "installed");
  const after = JSON.parse(fs.readFileSync(desktopConfig(home), "utf8"));
  assert.deepEqual(after, { ...original, mcpServers: { ...original.mcpServers, baton: ENTRY } });
  if (POSIX_MODES) assert.equal(fs.statSync(desktopConfig(home)).mode & 0o777, 0o600, "the file keeps its mode");
  assert.equal(fs.readFileSync(`${desktopConfig(home)}.baton-backup`, "utf8"), originalText);

  const before = tree(home);
  assert.equal(cli(home, "setup", "--agents", "claude-desktop").agents[0].result, "unchanged");
  assert.deepEqual(tree(home), before);

  // A moved app writes a new entry, and the backup stays the user's original file.
  fs.writeFileSync(desktopConfig(home), JSON.stringify({ ...after, mcpServers: { ...after.mcpServers, baton: { ...ENTRY, command: "/old/node" } } }));
  assert.equal(cli(home, "setup", "--agents", "claude-desktop").agents[0].result, "installed");
  assert.equal(JSON.parse(fs.readFileSync(desktopConfig(home), "utf8")).mcpServers.baton.command, process.execPath);
  assert.equal(fs.readFileSync(`${desktopConfig(home)}.baton-backup`, "utf8"), originalText);
});

test("setup leaves Claude Desktop's config alone when it is not a JSON object or its baton server is someone else's", () => {
  for (const text of ["{ not json", JSON.stringify({ mcpServers: { baton: { command: "/usr/local/bin/other-baton", args: [] } } }), "[]"]) {
    const home = fakeHome();
    fs.mkdirSync(path.join(home, DESKTOP), { recursive: true });
    fs.writeFileSync(desktopConfig(home), text);
    const before = tree(home);
    assert.equal(cli(home, "setup", "--agents", "claude-desktop").agents[0].result, "conflict", text);
    assert.deepEqual(tree(home), before);
  }
});

test("with the Baton extension installed in Claude Desktop, setup adds no second server", () => {
  const home = fakeHome();
  const ext = path.join(home, DESKTOP, "Claude Extensions", "local.mcpb.baton");
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, "manifest.json"), JSON.stringify({ name: "baton" }));
  const r = cli(home, "setup", "--agents", "claude-desktop");
  assert.deepEqual([r.agents[0].result, r.agents[0].restart], ["unchanged", null]);
  assert.equal(fs.existsSync(desktopConfig(home)), false);
  const listed = cli(home, "agents").at(-1);
  assert.deepEqual([listed.detected, listed.installed, listed.via], [true, true, "extension"]);
});

test("BATON_AGENT names the agent, ahead of a coding agent's own variable", async () => {
  const { detectAgent } = await import("../src/setup.js");
  assert.equal(detectAgent({ BATON_AGENT: "claude-desktop", CURSOR_AGENT: "1" }), "Claude");
  assert.equal(detectAgent({ CURSOR_AGENT: "1" }), "Grok Build");
  assert.equal(detectAgent({ BATON_AGENT: "grok" }), "Grok Build");
  assert.equal(detectAgent({ BATON_AGENT: "nobody" }), "Agent");
});

test("baton doctor --fix links the skill into whichever of ~/.cursor and ~/.grok exist, and a second run changes nothing", () => {
  /** @type {Record<string, [string, string]>} */
  const rows = { ".cursor": ["skill:cursor", `Grok Build has the baton skill (${shown(".cursor", "skills", "baton")})`], ".grok": ["skill:grok", `Grok Build CLI has the baton skill (${shown(".grok", "skills", "baton")})`] };
  for (const roots of [[".cursor"], [".grok"], [".cursor", ".grok"], []]) {
    const home = fakeHome(...roots);
    const doctor = () => baton(["doctor", "--fix", "--json", "--home-dir", home, "--apps-dir", NO_APPS, "--chrome-app", NO_APPS, "--chrome-dir", path.join(home, "Chrome")]).json();
    const first = doctor();
    const skillRows = (/** @type {any} */ r) => r.checks.filter((/** @type {any} */ c) => c.id.startsWith("skill:")).map((/** @type {any} */ c) => [c.id, c.status, c.detail]);
    assert.deepEqual(first.fixed.filter((/** @type {string} */ id) => id.startsWith("skill:")), roots.map((r) => rows[r][0]), roots.join(" ") || "no agent");
    assert.deepEqual(skillRows(first), roots.map((r) => [rows[r][0], "pass", rows[r][1]]), roots.join(" ") || "no agent");
    for (const r of [".cursor", ".grok"]) {
      const link = path.join(home, r, "skills", "baton");
      if (roots.includes(r)) assert.equal(linkOf(link), SKILL_DIR, link);
      else assert.equal(fs.existsSync(path.join(home, r)), false, `${r} is not created`);
    }
    const before = tree(home);
    const again = doctor();
    assert.deepEqual(again.fixed, [], roots.join(" ") || "no agent");
    assert.deepEqual(skillRows(again), skillRows(first));
    assert.deepEqual(tree(home), before);
  }
});

test("GROK_HOME moves the Grok Build CLI's folder: empty means ~/.grok, a missing folder or a file is not the CLI, a folder gets the skill", () => {
  const home = fakeHome(".grok");
  const outside = fs.realpathSync(tempDir("baton-grok-home-"));
  const file = path.join(outside, "a-file");
  fs.writeFileSync(file, "");
  const setup = (/** @type {string} */ grokHome, /** @type {string} */ cwd = outside) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/baton.js", import.meta.url)), "setup", "--json", "--home-dir", home, "--apps-dir", NO_APPS], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GROK_HOME: grokHome, BATON_HOME: tempDir("baton-cli-") },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout).agents.map((/** @type {any} */ a) => [a.id, a.result, a.path]);
  };
  for (const missing of [path.join(outside, "nowhere"), file]) {
    assert.deepEqual(setup(missing), [], missing);
    assert.equal(fs.existsSync(path.join(home, ".grok", "skills")), false, "~/.grok is not the CLI's folder while GROK_HOME is set");
    assert.equal(fs.existsSync(path.join(outside, "nowhere")), false, "a missing GROK_HOME is not created");
  }
  assert.deepEqual(setup(""), [["grok", "installed", shown(".grok", "skills", "baton")]]);
  fs.mkdirSync(path.join(outside, "grok"));
  assert.deepEqual(setup(path.join(outside, "grok")), [["grok", "installed", path.join(outside, "grok", "skills", "baton")]]);
  assert.equal(linkOf(path.join(outside, "grok", "skills", "baton")), SKILL_DIR);
  const before = tree(outside);
  assert.deepEqual(setup(path.join(outside, "grok")), [["grok", "unchanged", path.join(outside, "grok", "skills", "baton")]]);
  assert.deepEqual(setup("grok"), [["grok", "unchanged", path.join(outside, "grok", "skills", "baton")]], "a relative GROK_HOME is read from the current directory");
  assert.deepEqual(tree(outside), before);
});

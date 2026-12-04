// @ts-check
// `baton agents` and `baton setup`: give each agent Baton the way it can use it, and put a `baton`
// command on the user's PATH. Coding agents with a shell get the baton skill (a symlink to this
// package's skill/ directory). Claude Desktop has no shell, so it gets the `baton mcp` server as
// `mcpServers.baton` in its config file. Idempotent, and a file or entry baton did not create is
// reported as a conflict, never replaced.

import fs from "node:fs";
import path from "node:path";
import { BatonError } from "./errors.js";
import { linkRoot, nodeFor, replaceLink } from "./install.js";
import { platform } from "./platform/index.js";

/**
 * `env` names variables each coding agent sets in the shell commands it runs (read from each one's
 * 2026-10 build): Claude Code sets CLAUDECODE=1, Codex sets CODEX_THREAD_ID (and CODEX_SANDBOX inside
 * its sandbox), Grok Build's agent (formerly Cursor) sets CURSOR_AGENT=1. Claude Desktop sets nothing,
 * so its config entry sets BATON_AGENT to its id. `homeEnv` names a variable that moves an agent's
 * folder from `root`, as GROK_HOME moves the Grok Build CLI's ~/.grok; a relative value resolves
 * against the current directory.
 */
export const AGENTS = /** @type {const} */ ([
  { id: "claude-code", name: "Claude Code", label: "Claude", env: ["CLAUDECODE"], install: { kind: "skill", root: ".claude" } },
  { id: "codex", name: "Codex", label: "Codex", env: ["CODEX_THREAD_ID", "CODEX_SANDBOX"], install: { kind: "skill", root: ".codex" } },
  { id: "cursor", name: "Grok Build", label: "Grok Build", env: ["CURSOR_AGENT"], install: { kind: "skill", root: ".cursor" } },
  { id: "grok", name: "Grok Build CLI", label: "Grok Build", env: [], install: { kind: "skill", root: ".grok", homeEnv: "GROK_HOME" } },
  { id: "claude-desktop", name: "Claude Desktop", label: "Claude", env: [], install: { kind: "mcp", app: platform.claudeDesktop.app, support: platform.claudeDesktop.support } },
]);
/** @typedef {(typeof AGENTS)[number]} Agent */

/** The agent that runs this process, or "Agent" when none is recognized. @param {NodeJS.ProcessEnv} env */
export function detectAgent(env) {
  return (AGENTS.find((a) => a.id === env.BATON_AGENT) ?? AGENTS.find((a) => a.env.some((v) => env[v])))?.label ?? "Agent";
}

const SKILL_DIR = path.join(linkRoot(), "skill");
const BIN = path.join(linkRoot(), "bin", "baton.js");
const WRAPPER_MARK = "# Written by `baton setup --cli`; run it again to update this file.";
const DESKTOP_CONFIG = "claude_desktop_config.json";
const BACKUP_SUFFIX = ".baton-backup";

/** @typedef {"installed" | "unchanged" | "conflict"} SetupResult */
/** @typedef {{ applications?: string[] }} Where */

/** @param {string} home @param {Agent & { install: { kind: "skill" } }} agent */
function skillRoot(home, agent) {
  const moved = "homeEnv" in agent.install ? process.env[agent.install.homeEnv] : undefined;
  return moved ? path.resolve(moved) : path.join(home, agent.install.root);
}
/** @param {string} home @param {Agent & { install: { kind: "skill" } }} agent */
const skillPath = (home, agent) => path.join(skillRoot(home, agent), "skills", "baton");
/** @param {string} home @param {Agent & { install: { kind: "mcp" } }} agent */
const configPath = (home, agent) => path.join(home, agent.install.support, DESKTOP_CONFIG);

/** @param {string} home @param {string} file */
const tilde = (home, file) => (file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file);

/** @param {string} home @param {Agent} agent @param {Where} where */
function detected(home, agent, where) {
  if (agent.install.kind === "skill") return fs.statSync(skillRoot(home, agent), { throwIfNoEntry: false })?.isDirectory() ?? false;
  const { app, support } = agent.install;
  const applications = where.applications ?? platform.claudeDesktop.applications(home);
  return applications.some((dir) => fs.existsSync(path.join(dir, app))) || fs.existsSync(path.join(home, support));
}

/**
 * What is at an agent's skill path. A symlink to another baton skill directory (an older install, a moved
 * app) or to nothing is baton's to replace; anything else belongs to the user.
 * @param {string} file @returns {"ours" | "absent" | "stale" | "foreign"}
 */
function skillLinkState(file) {
  const resolved = linkTarget(file);
  if (resolved === null) return fs.existsSync(file) ? "foreign" : "absent";
  if (resolved === SKILL_DIR) return "ours";
  if (!fs.existsSync(resolved)) return "stale";
  return isBatonSkill(resolved) ? "stale" : "foreign";
}

/** @param {string} dir */
function isBatonSkill(dir) {
  try {
    return /^name: baton$/m.test(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"));
  } catch {
    return false;
  }
}

/**
 * One row per agent. `kind` says how the agent gets Baton: "skill" (a link at `path`) or "mcp" (the
 * server in the config file at `path`). A skill counts as installed when its path links to any baton
 * skill directory: this package's, or another copy such as an older install's; `target` is the
 * directory the link resolves to. The MCP server counts as installed when the config has Baton's entry
 * or Claude Desktop has the Baton extension (`via` says which).
 * @param {string} home @param {Where} [where]
 */
export function listAgents(home, where = {}) {
  return AGENTS.map((a) => {
    const base = { id: a.id, name: a.name, kind: a.install.kind, detected: detected(home, a, where) };
    if (a.install.kind === "skill") {
      const file = skillPath(home, /** @type {any} */ (a));
      const target = linkTarget(file);
      return { ...base, installed: target !== null && (target === SKILL_DIR || isBatonSkill(target)), path: tilde(home, file), target: target && tilde(home, target), via: null };
    }
    const file = configPath(home, /** @type {any} */ (a));
    const via = hasBatonExtension(home, a.install.support) ? "extension" : desktopEntryState(file).state === "ours" ? "config" : null;
    return { ...base, installed: via !== null, path: tilde(home, file), target: null, via };
  });
}

/** Where the symlink at `file` points, resolved, or null when `file` is not a symlink. @param {string} file */
function linkTarget(file) {
  try {
    return path.resolve(path.dirname(file), fs.readlinkSync(file));
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "ENOENT" || code === "EINVAL") return null;
    throw e;
  }
}

/**
 * On Windows the link is a junction, which needs no Developer Mode.
 * @param {string} file
 */
function linkSkill(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.baton-${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(SKILL_DIR, tmp, "junction");
  replaceLink(tmp, file);
}

/** Writes `text` to `file` through a rename, keeping the file's mode. @param {string} file @param {string} text @param {number} mode */
function writeAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.baton-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

/**
 * The `baton` command files in ~/.local/bin (one on macOS; on Windows one for PowerShell and one for
 * Git Bash) with the text each should hold, and what is there now.
 * @param {string} home @param {string} node
 */
function wrappers(home, node) {
  const dir = path.join(home, ".local", "bin");
  return platform.commandFiles.map((c) => {
    const file = path.join(dir, c.name);
    const text = c.text(node, BIN, WRAPPER_MARK, dir);
    return { file, text, state: wrapperState(file, text) };
  });
}

/** The state of the command as a whole: someone else's if any file is, baton's only if every file is. @param {ReturnType<typeof wrappers>} files */
const commandState = (files) => (files.some((w) => w.state === "foreign") ? "foreign" : (files.find((w) => w.state !== "ours")?.state ?? "ours"));

/** The file the command's state comes from, to name to the user: someone else's first, then one baton has yet to write. @param {ReturnType<typeof wrappers>} files */
const decidingFile = (files) => files.find((w) => w.state === "foreign") ?? files.find((w) => w.state !== "ours") ?? files[0];

/** Writes every file of the command, or none while one of them belongs to someone else. @param {ReturnType<typeof wrappers>} files @returns {SetupResult} */
function writeWrappers(files) {
  const state = commandState(files);
  if (state === "foreign") return "conflict";
  if (state === "ours") return "unchanged";
  for (const w of files) if (w.state !== "ours") writeAtomic(w.file, w.text, 0o755);
  return "installed";
}

/** The `mcpServers.baton` entry: this runtime and this package's baton, named as Claude Desktop. @param {string} node */
export const desktopEntry = (node) => ({ command: node, args: [BIN, "mcp"], env: { BATON_AGENT: "claude-desktop" } });

/** An `mcpServers.baton` entry baton wrote, from any copy of baton. @param {any} entry */
const isBatonEntry = (entry) => entry?.env?.BATON_AGENT === "claude-desktop" && Array.isArray(entry.args) && entry.args.at(-1) === "mcp";

/**
 * Claude Desktop's config file as Baton sees it: missing, unreadable as a JSON object (Baton leaves it
 * alone), or parsed, with whether `mcpServers.baton` is absent, Baton's, or someone else's.
 * @param {string} file
 */
function desktopEntryState(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return /** @type {const} */ ({ state: "absent", config: {}, text: null });
    throw e;
  }
  let config;
  try {
    config = text.trim() ? JSON.parse(text) : {};
  } catch {
    return /** @type {const} */ ({ state: "foreign", config: null, text });
  }
  const servers = config?.mcpServers;
  const invalid = typeof config !== "object" || config === null || Array.isArray(config) || (servers !== undefined && (typeof servers !== "object" || servers === null || Array.isArray(servers)));
  if (invalid) return /** @type {const} */ ({ state: "foreign", config: null, text });
  const entry = servers?.baton;
  const state = entry === undefined ? "absent" : isBatonEntry(entry) ? "ours" : "foreign";
  return { state, config, text };
}

/**
 * Adds or updates `mcpServers.baton` and keeps every other key and server as it was. The first time
 * baton changes an existing file it copies it to `<file>.baton-backup`.
 * @param {string} file @param {ReturnType<typeof desktopEntry>} entry @returns {SetupResult}
 */
function installDesktopEntry(file, entry) {
  const current = desktopEntryState(file);
  if (current.state === "foreign" || current.config === null) return "conflict";
  const servers = current.config.mcpServers ?? {};
  if (JSON.stringify(servers.baton) === JSON.stringify(entry)) return "unchanged";
  let mode = 0o644;
  if (current.text !== null) {
    mode = fs.statSync(file).mode & 0o777;
    const backup = `${file}${BACKUP_SUFFIX}`;
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, current.text, { mode });
  }
  writeAtomic(file, `${JSON.stringify({ ...current.config, mcpServers: { ...servers, baton: entry } }, null, 2)}\n`, mode);
  return "installed";
}

/** Claude Desktop has the Baton extension (Baton.mcpb) installed. @param {string} home @param {string} support */
function hasBatonExtension(home, support) {
  const dir = path.join(home, support, "Claude Extensions");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((n) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, n, "manifest.json"), "utf8")).name === "baton";
    } catch {
      return false;
    }
  });
}

/** @param {string} home @param {Where} [where] */
export function linkStates(home, where = {}) {
  const agents = AGENTS.filter((a) => detected(home, a, where)).map((a) => {
    if (a.install.kind === "skill") {
      const file = skillPath(home, /** @type {any} */ (a));
      return { id: a.id, name: a.name, kind: a.install.kind, path: tilde(home, file), state: skillLinkState(file), launcher: null };
    }
    const file = configPath(home, /** @type {any} */ (a));
    const base = { id: a.id, name: a.name, kind: a.install.kind, path: tilde(home, file) };
    if (hasBatonExtension(home, a.install.support)) return { ...base, state: /** @type {const} */ ("extension"), launcher: null };
    const current = desktopEntryState(file);
    const entry = current.config?.mcpServers?.baton;
    if (current.state !== "ours") return { ...base, state: current.state, launcher: null };
    const same = JSON.stringify(entry) === JSON.stringify(desktopEntry(nodeFor()));
    return { ...base, state: same ? /** @type {const} */ ("ours") : /** @type {const} */ ("stale"), launcher: [entry.command, ...entry.args.slice(0, -1)] };
  });
  const files = wrappers(home, nodeFor());
  return { agents, cli: { path: tilde(home, decidingFile(files).file), state: commandState(files) } };
}

/** @param {string} file @param {string} text @returns {"ours" | "absent" | "stale" | "foreign"} */
function wrapperState(file, text) {
  try {
    if (!fs.lstatSync(file).isFile()) return "foreign";
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return "absent";
    throw e;
  }
  const current = fs.readFileSync(file, "utf8");
  if (!current.includes(WRAPPER_MARK)) return "foreign";
  return current === text ? "ours" : "stale";
}

/**
 * @param {string} home @param {{ agents?: string[], cli: boolean } & Where} opts `agents` defaults to
 * every detected agent.
 */
export function setup(home, opts) {
  const unknown = (opts.agents ?? []).filter((id) => !AGENTS.some((a) => a.id === id));
  if (unknown.length) throw new BatonError("usage", `unknown agent ${unknown.join(", ")}; choose from ${AGENTS.map((a) => a.id).join(", ")}`);
  const node = nodeFor();
  const chosen = AGENTS.filter((a) => (opts.agents ? opts.agents.includes(a.id) : detected(home, a, opts)));
  const agents = chosen.map((a) => {
    if (a.install.kind === "mcp") {
      const file = configPath(home, /** @type {any} */ (a));
      // The extension already serves Baton; a config entry as well would give Claude every tool twice.
      const result = hasBatonExtension(home, a.install.support) ? "unchanged" : installDesktopEntry(file, desktopEntry(node));
      return { id: a.id, kind: a.install.kind, path: tilde(home, file), result, restart: result === "installed" ? a.name : null };
    }
    const file = skillPath(home, /** @type {any} */ (a));
    const state = skillLinkState(file);
    /** @type {SetupResult} */
    let result = "unchanged";
    if (state === "foreign") result = "conflict";
    else if (state !== "ours") {
      linkSkill(file);
      result = "installed";
    }
    return { id: a.id, kind: a.install.kind, path: tilde(home, file), result, restart: null };
  });
  const files = opts.cli ? wrappers(home, node) : null;
  const cli = files ? { path: tilde(home, decidingFile(files).file), result: writeWrappers(files) } : null;
  return { agents, cli };
}

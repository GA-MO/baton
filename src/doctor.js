// @ts-check

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { browserState, cdpPort } from "./browser.js";
import { cookieCount, readImportRecord, undecryptableCookieHosts } from "./imported.js";
import { DOMAIN, FULL_DISK_ACCESS, chromeAccess, chromeDeniedMessage } from "./import.js";
import { ROOT, locate, realpathOrNull } from "./install.js";
import { INSTALL_COMMAND } from "./self-update.js";
import { linkStates, setup } from "./setup.js";
import { registrableDomain } from "./sites.js";

/** @typedef {import("./store.js").Paths} Paths */

/**
 * @typedef {{ id: string, status: "pass", detail: string }
 *   | { id: string, status: "off", detail: string, command: string }
 *   | { id: string, status: "fail", detail: string, fix: string, command: string | null, auto: boolean }} Check
 * @typedef {{ check: Check, repair?: () => { restart: string | null } }} Finding
 * @typedef {{ home: string, p: Paths, applications?: string[], chromeApp: string, chromeDir: string }} Where
 */

const SQLITE_NOTADB = 26;
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const FIX = "baton doctor --fix";

/** @param {string} id @param {string} detail @returns {Finding} */
const pass = (id, detail) => ({ check: { id, status: "pass", detail } });
/** @param {string} id @param {string} detail @param {string} fix @param {string | null} command @returns {Finding} */
const manual = (id, detail, fix, command) => ({ check: { id, status: "fail", detail, fix, command, auto: false } });
/** @param {string} id @param {string} detail @param {string} fix @param {() => { restart: string | null }} repair @returns {Finding} */
const auto = (id, detail, fix, repair) => ({ check: { id, status: "fail", detail, fix, command: FIX, auto: true }, repair });

/** @param {Where} w @returns {Finding} */
function chrome(w) {
  if (fs.existsSync(w.chromeApp)) return pass("chrome", `Google Chrome is in ${path.dirname(w.chromeApp)}`);
  return manual("chrome", `Google Chrome is not in ${path.dirname(w.chromeApp)}`, "Install Google Chrome from https://www.google.com/chrome/", "open https://www.google.com/chrome/");
}

/** @returns {Finding} */
function install() {
  const at = locate();
  if (at.kind === "checkout") return pass("install", `baton runs from a source checkout in ${at.root} on Node.js ${process.versions.node}`);
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).nodeRuntime?.version;
  const node = path.join(at.current, "node");
  const runs = realpathOrNull(node) === path.join(at.dir, "node", pinned, "bin", "node") && spawnSync(node, ["--version"], { timeout: 10_000 }).status === 0;
  if (runs) return pass("install", `baton is installed in ${at.dir} with its own Node.js ${pinned}`);
  return manual("install", `The Node.js ${pinned} baton runs on (${node}) is missing or does not run`, "Install baton again", INSTALL_COMMAND);
}

/** @param {Where} w @returns {Finding[]} */
function links(w) {
  const states = linkStates(w.home, { applications: w.applications });
  /** @param {string[]} agents @param {boolean} cli */
  const relink = (agents, cli) => () => ({ restart: setup(w.home, { agents, cli, applications: w.applications }).agents.find((a) => a.restart)?.restart ?? null });
  const { cli } = states;
  /** @type {Finding[]} */
  const rows = [
    cli.state === "ours"
      ? pass("command", `${cli.path} runs this baton`)
      : cli.state === "foreign"
        ? manual("command", `${cli.path} is not baton's command`, `Move ${cli.path} somewhere else, then run ${FIX}`, null)
        : auto("command", cli.state === "absent" ? `There is no ${cli.path}` : `${cli.path} runs another copy of baton`, `${FIX} writes it`, relink([], true)),
  ];
  for (const a of states.agents) {
    const id = a.id === "claude-desktop" ? a.id : `skill:${a.id}`;
    if (a.state === "ours" || a.state === "extension") {
      rows.push(pass(id, a.state === "extension" ? `${a.name} has the Baton extension` : a.kind === "skill" ? `${a.name} has the baton skill (${a.path})` : `${a.name} starts this baton (${a.path})`));
    } else if (a.state === "foreign") {
      const what = a.kind === "skill" ? `${a.path} is not baton's skill` : `${a.path} has a "baton" server baton did not write, or is not valid JSON`;
      rows.push(manual(id, what, `Move it aside or fix it, then run ${FIX}`, null));
    } else if (a.kind === "mcp" && a.state === "absent") {
      rows.push({ check: { id, status: "off", detail: `${a.name} does not have Baton; add it to use Baton in Claude Desktop's chat`, command: "baton setup --agents claude-desktop" } });
    } else {
      const why = a.kind === "skill" ? (a.state === "absent" ? `${a.name} has no baton skill at ${a.path}` : `${a.path} links to another copy of baton, or to nothing`) : desktopProblem(a.name, a.launcher ?? []);
      rows.push(auto(id, why, `${FIX} links it to this baton`, relink([a.id], false)));
    }
  }
  return rows;
}

/** @param {string} name @param {unknown[]} launcher */
function desktopProblem(name, launcher) {
  const missing = launcher.find((part) => typeof part !== "string" || !fs.existsSync(part));
  if (missing !== undefined) return `${name}'s Baton entry starts ${String(missing)}, which does not exist`;
  return `${name}'s Baton entry starts another copy of baton (${launcher.join(" ")})`;
}

/** @param {Where} w @returns {Finding} */
function onPath(w) {
  const shell = spawnSync("/bin/zsh", ["-lic", 'print -r -- "$PATH"'], { encoding: "utf8", env: { HOME: w.home, USER: process.env.USER ?? "" }, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
  const dirs = (shell.stdout?.trim().split("\n").at(-1) ?? "").split(":");
  const bin = path.join(w.home, ".local", "bin");
  if (dirs.includes(bin)) return pass("path", "~/.local/bin is on your PATH");
  const zprofile = path.join(w.home, ".zprofile");
  if (readOrEmpty(zprofile).includes(PATH_LINE)) {
    return manual("path", "~/.zprofile adds ~/.local/bin to PATH, but a new zsh still does not have it", "Look for a line in ~/.zshrc, ~/.zprofile or ~/.zlogin that sets PATH after it, and add ~/.local/bin there", "grep -sn PATH ~/.zprofile ~/.zshrc ~/.zlogin");
  }
  return auto("path", "~/.local/bin is not on your PATH, so new terminals and agents do not find baton", `${FIX} adds it in ~/.zprofile; then open a new terminal and restart your agent`, () => {
    fs.appendFileSync(zprofile, `\n${PATH_LINE}\n`);
    return { restart: "your terminal and your agent" };
  });
}

/** @param {string} file */
function readOrEmpty(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** @param {Where} w @returns {Promise<Finding>} */
async function port(w) {
  let wanted;
  try {
    wanted = cdpPort();
  } catch (e) {
    return manual("port", e instanceof Error ? e.message : String(e), "Unset BATON_PORT, or set it to a free port from 1024 to 65535", "unset BATON_PORT");
  }
  const st = await browserState(w.p, wanted);
  switch (st.state) {
    case "stopped":
      return pass("port", `Port ${wanted} is free for the agent Chrome`);
    case "running":
      if (st.port === wanted) return pass("port", `The agent Chrome is running on port ${wanted}`);
      return manual("port", `The agent Chrome is running on port ${st.port}, not ${wanted}`, "Stop it; the next run starts it on the right port", "baton stop");
    case "unresponsive":
      return manual("port", `The agent Chrome (pid ${st.pid}) does not answer on its debugging port`, "Stop it; the next run starts a new one", "baton stop");
    case "port-conflict": {
      const holder = listener(wanted);
      return manual("port", `Port ${wanted} is in use by ${holder ?? "another program"}, so the agent Chrome cannot start`, `Quit ${holder ?? "that program"}, or give baton another port with BATON_PORT=${wanted + 1}`, `lsof -nP -iTCP:${wanted} -sTCP:LISTEN`);
    }
  }
}

/** @param {number} port */
function listener(port) {
  const out = spawnSync("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8", timeout: 5_000 }).stdout ?? "";
  const pid = /^p(\d+)$/m.exec(out)?.[1];
  const name = /^c(.+)$/m.exec(out)?.[1];
  return pid && name ? `${name} (pid ${pid})` : null;
}

/** @param {Where} w @returns {Finding} */
function chromeProfiles(w) {
  const access = chromeAccess(w.chromeDir);
  if (access.state === "readable") return pass("chrome-profiles", "baton can read your Chrome profiles from here, to list them and their sites");
  if (access.state === "missing") return { check: { id: "chrome-profiles", status: "off", detail: `There are no Chrome profiles in ${w.chromeDir} yet`, command: "open -a 'Google Chrome'" } };
  const { name, agentApp } = access.host;
  const denied = chromeDeniedMessage(w.chromeDir, name);
  if (!agentApp) return manual("chrome-profiles", `${denied}. baton import needs it`, `In System Settings, Privacy & Security, Full Disk Access, turn on ${name}, then quit and reopen it`, FULL_DISK_ACCESS);
  return {
    check: {
      id: "chrome-profiles",
      status: "off",
      detail: `${denied}. Only listing your profiles and sites from ${name} needs it. Run baton import yourself in a terminal that has Full Disk Access: from one without it, every Chrome file is unreadable`,
      command: FULL_DISK_ACCESS,
    },
  };
}

/** @param {string[]} hosts */
function importableSites(hosts) {
  const domains = hosts.map(registrableDomain).filter((d) => DOMAIN.test(d) && !/^[\d.]+$/.test(d) && !d.endsWith(".localhost"));
  return [...new Set(domains)].sort();
}

/** @param {Where} w @returns {Promise<Finding>} */
async function signIns(w) {
  const cookies = path.join(w.p.userData, "Default", "Cookies");
  // Only a file that is not a database means an empty start: a locked file or a hot journal is Chrome mid-write.
  const dropped = await undecryptableCookieHosts(cookies).catch((/** @type {Error & { errcode?: number }} */ e) => (e.errcode === SQLITE_NOTADB ? e : []));
  if (dropped instanceof Error)
    return manual("sign-ins", `The agent browser's cookies cannot be read (${dropped.message} in ${cookies}), so the agent Chrome starts with none`, "Run baton stop, then baton import again for the sites you need", "baton stop && baton import --only github.com");
  if (dropped.length) {
    const sites = importableSites(dropped);
    return manual(
      "sign-ins",
      `${cookieCount(dropped.length)} in the agent browser ${dropped.length === 1 ? "uses" : "use"} a key the agent Chrome does not read, so it deletes them and the other cookies of their sites when it starts, and those sites sign the agent out. If they come back after an import, this Chrome version ignores the switch that turns its second cookie key off: run baton update`,
      sites.length ? "Quit the agent Chrome and import those sites again" : "Sign in to those sites again in the agent browser",
      sites.length ? `baton stop && baton import --only ${sites.join(",")}` : null,
    );
  }
  const record = readImportRecord(w.p.imported);
  if (record) return pass("sign-ins", `The agent browser has sign-ins imported from your Chrome profile "${record.from}" on ${record.at}`);
  return { check: { id: "sign-ins", status: "off", detail: "The agent browser has none of your sign-ins; copy a site's sign-in yourself in Terminal, not through an agent", command: "baton import --only github.com" } };
}

/** @param {Where} w @returns {Promise<Finding[]>} */
async function findings(w) {
  return [chrome(w), install(), ...links(w), onPath(w), await port(w), chromeProfiles(w), await signIns(w)];
}

/** @param {Where} w @param {{ fix: boolean }} opts */
export async function doctor(w, { fix }) {
  let found = await findings(w);
  /** @type {string[]} */
  const fixed = [];
  /** @type {string[]} */
  const restart = [];
  if (fix) {
    for (const { check, repair } of found) {
      if (!repair) continue;
      const app = repair().restart;
      fixed.push(check.id);
      if (app && !restart.includes(app)) restart.push(app);
    }
    if (fixed.length) found = await findings(w);
  }
  const checks = found.map((f) => f.check);
  return { ok: checks.every((c) => c.status !== "fail"), checks, fixed, restart };
}

/** @param {Awaited<ReturnType<typeof doctor>>} r */
export function doctorLines(r) {
  const lines = r.fixed.map((id) => `fixed\t${id}`);
  for (const app of r.restart) lines.push(`Quit and reopen ${app} to load Baton.`);
  for (const c of r.checks) {
    lines.push(`${c.status === "fail" ? "FAIL" : c.status}\t${c.id}\t${c.detail}`);
    if (c.status === "fail") lines.push(`\t\t${c.fix}${c.command && !c.auto ? `: ${c.command}` : ""}`);
    if (c.status === "off") lines.push(`\t\tto turn it on: ${c.command}`);
  }
  const failing = r.checks.filter((c) => c.status === "fail");
  const fixable = failing.filter((c) => c.status === "fail" && c.auto).length;
  if (failing.length === 0) lines.push("Everything baton needs is in place.");
  else lines.push(`${failing.length} ${failing.length === 1 ? "check fails" : "checks fail"}${fixable ? `; ${FIX} fixes ${fixable === failing.length ? (fixable === 1 ? "it" : "them all") : `${fixable} of them`}` : ""}.`);
  return lines;
}

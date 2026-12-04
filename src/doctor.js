// @ts-check

import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { browserState, cdpPort } from "./browser.js";
import { cookieCount, readImportRecord, undecryptableCookieHosts } from "./imported.js";
import { DOMAIN, FULL_DISK_ACCESS, chromeAccess, chromeDeniedMessage } from "./import.js";
import { ROOT, locate, realpathOrNull } from "./install.js";
import { INSTALL_COMMAND } from "./self-update.js";
import { AGENTS, linkStates, setup } from "./setup.js";
import { registrableDomain } from "./sites.js";

/** @typedef {import("./store.js").Paths} Paths */

/**
 * @typedef {{ id: string, status: "pass", detail: string }
 *   | { id: string, status: "off", detail: string, command: string }
 *   | { id: string, status: "fail", detail: string, fix: string, command: string | null, auto: boolean }} Check
 * @typedef {{ check: Check, brief: string, repair?: () => { restart: string | null } }} Finding
 * @typedef {{ home: string, p: Paths, applications?: string[], chromeApp: string, chromeDir: string }} Where
 * @typedef {{ id: string, label: string, finding: Promise<Finding> }} Probe
 * @typedef {{ kind: "checking", checks: { id: string, label: string }[] } | { kind: "checked", check: Check, brief: string } | { kind: "fixing", ids: string[] }} DoctorEvent
 */

const SQLITE_NOTADB = 26;
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
export const FIX = "baton doctor --fix";
const LABELS = /** @type {Record<string, string>} */ ({ chrome: "Google Chrome", install: "Install", command: "Command", path: "PATH", port: "Port", "chrome-profiles": "Chrome profiles", "sign-ins": "Sign-ins" });

/** Each finding takes a brief, the few words a terminal row shows; `--json` keeps the full detail and never sees it. */
/** @param {string} id @param {string} brief @param {string} detail @returns {Finding} */
const pass = (id, brief, detail) => ({ check: { id, status: "pass", detail }, brief });
/** @param {string} id @param {string} brief @param {string} detail @param {string} command @returns {Finding} */
const off = (id, brief, detail, command) => ({ check: { id, status: "off", detail, command }, brief });
/** @param {string} id @param {string} brief @param {string} detail @param {string} fix @param {string | null} command @returns {Finding} */
const manual = (id, brief, detail, fix, command) => ({ check: { id, status: "fail", detail, fix, command, auto: false }, brief });
/** @param {string} id @param {string} brief @param {string} detail @param {string} fix @param {() => { restart: string | null }} repair @returns {Finding} */
const auto = (id, brief, detail, fix, repair) => ({ check: { id, status: "fail", detail, fix, command: FIX, auto: true }, brief, repair });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** An ISO time as a person says it: 4 Dec, with the year when it is not this one. @param {string} iso @param {Date} [now] */
export function day(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}

/** @param {string} file */
const tildePath = (file) => {
  const home = process.env.HOME ?? "";
  return home && file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
};

/** @param {Where} w @returns {Finding} */
function chrome(w) {
  const dir = path.dirname(w.chromeApp);
  if (fs.existsSync(w.chromeApp)) return pass("chrome", `in ${tildePath(dir)}`, `Google Chrome is in ${dir}`);
  return manual("chrome", `not found in ${tildePath(dir)}`, `Google Chrome is not in ${path.dirname(w.chromeApp)}`, "Install Google Chrome from https://www.google.com/chrome/", "open https://www.google.com/chrome/");
}

/** @param {string} file @param {string[]} args @param {import("node:child_process").ExecFileOptions} opts */
function exec(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, { ...opts, encoding: "utf8" }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? "") })).stdin?.end();
  });
}

/** @returns {Promise<Finding>} */
async function install() {
  const at = locate();
  if (at.kind === "checkout") return pass("install", `source checkout, Node.js ${process.versions.node}`, `baton runs from a source checkout in ${at.root} on Node.js ${process.versions.node}`);
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).nodeRuntime?.version;
  const node = path.join(at.current, "node");
  const runs = realpathOrNull(node) === path.join(at.dir, "node", pinned, "bin", "node") && (await exec(node, ["--version"], { timeout: 10_000 })).ok;
  if (runs) return pass("install", `${tildePath(at.dir)}, Node.js ${pinned}`, `baton is installed in ${at.dir} with its own Node.js ${pinned}`);
  return manual("install", `its Node.js ${pinned} does not run`, `The Node.js ${pinned} baton runs on (${node}) is missing or does not run`, "Install baton again", INSTALL_COMMAND);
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
      ? pass("command", "runs this baton", `${cli.path} runs this baton`)
      : cli.state === "foreign"
        ? manual("command", `not baton's: ${cli.path}`, `${cli.path} is not baton's command`, `Move ${cli.path} somewhere else, then run ${FIX}`, null)
        : cli.state === "absent"
          ? auto("command", `no ${cli.path}`, `There is no ${cli.path}`, `${FIX} writes it`, relink([], true))
          : auto("command", "runs another baton", `${cli.path} runs another copy of baton`, `${FIX} writes it`, relink([], true)),
  ];
  for (const a of states.agents) {
    const id = a.id === "claude-desktop" ? a.id : `skill:${a.id}`;
    if (a.state === "ours" || a.state === "extension") {
      rows.push(pass(id, a.state === "extension" ? "extension installed" : "linked", a.state === "extension" ? `${a.name} has the Baton extension` : a.kind === "skill" ? `${a.name} has the baton skill (${a.path})` : `${a.name} starts this baton (${a.path})`));
    } else if (a.state === "foreign") {
      const what = a.kind === "skill" ? `${a.path} is not baton's skill` : `${a.path} has a "baton" server baton did not write, or is not valid JSON`;
      rows.push(manual(id, `not baton's: ${a.path}`, what, `Move it aside or fix it, then run ${FIX}`, null));
    } else if (a.kind === "mcp" && a.state === "absent") {
      rows.push(off(id, "not added", `${a.name} does not have Baton; add it to use Baton in Claude Desktop's chat`, "baton setup --agents claude-desktop"));
    } else {
      const [brief, why] =
        a.kind === "skill"
          ? a.state === "absent"
            ? ["not linked", `${a.name} has no baton skill at ${a.path}`]
            : ["links elsewhere", `${a.path} links to another copy of baton, or to nothing`]
          : desktopProblem(a.name, a.launcher ?? []);
      rows.push(auto(id, brief, why, `${FIX} links it to this baton`, relink([a.id], false)));
    }
  }
  return rows;
}

/** @param {string} name @param {unknown[]} launcher @returns {[string, string]} the brief and the detail */
function desktopProblem(name, launcher) {
  const missing = launcher.find((part) => typeof part !== "string" || !fs.existsSync(part));
  if (missing !== undefined) return ["starts a missing file", `${name}'s Baton entry starts ${String(missing)}, which does not exist`];
  return ["starts another baton", `${name}'s Baton entry starts another copy of baton (${launcher.join(" ")})`];
}

/** @param {Where} w @returns {Promise<Finding>} */
async function onPath(w) {
  // Detached, so the interactive zsh cannot take the terminal from doctor while its rows still draw.
  const shell = await exec("/bin/zsh", ["-lic", 'print -r -- "$PATH"'], { env: { HOME: w.home, USER: process.env.USER ?? "" }, timeout: 10_000, detached: true });
  const dirs = (shell.stdout.trim().split("\n").at(-1) ?? "").split(":");
  const bin = path.join(w.home, ".local", "bin");
  if (dirs.includes(bin)) return pass("path", "~/.local/bin on PATH", "~/.local/bin is on your PATH");
  const zprofile = path.join(w.home, ".zprofile");
  if (readOrEmpty(zprofile).includes(PATH_LINE)) {
    return manual("path", "set in ~/.zprofile, lost by a new zsh", "~/.zprofile adds ~/.local/bin to PATH, but a new zsh still does not have it", "Look for a line in ~/.zshrc, ~/.zprofile or ~/.zlogin that sets PATH after it, and add ~/.local/bin there", "grep -sn PATH ~/.zprofile ~/.zshrc ~/.zlogin");
  }
  return auto("path", "~/.local/bin not on PATH", "~/.local/bin is not on your PATH, so new terminals and agents do not find baton", `${FIX} adds it in ~/.zprofile; then open a new terminal and restart your agent`, () => {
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
    return manual("port", "BATON_PORT is not a usable port", e instanceof Error ? e.message : String(e), "Unset BATON_PORT, or set it to a free port from 1024 to 65535", "unset BATON_PORT");
  }
  const st = await browserState(w.p, wanted);
  switch (st.state) {
    case "stopped":
      return pass("port", `${wanted} free`, `Port ${wanted} is free for the agent Chrome`);
    case "running":
      if (st.port === wanted) return pass("port", `${wanted}, agent Chrome running`, `The agent Chrome is running on port ${wanted}`);
      return manual("port", `agent Chrome on ${st.port}, not ${wanted}`, `The agent Chrome is running on port ${st.port}, not ${wanted}`, "Stop it; the next run starts it on the right port", "baton stop");
    case "unresponsive":
      return manual("port", `agent Chrome (pid ${st.pid}) not answering`, `The agent Chrome (pid ${st.pid}) does not answer on its debugging port`, "Stop it; the next run starts a new one", "baton stop");
    case "port-conflict": {
      const holder = listener(wanted);
      return manual("port", `${wanted} taken by ${holder ?? "another program"}`, `Port ${wanted} is in use by ${holder ?? "another program"}, so the agent Chrome cannot start`, `Quit ${holder ?? "that program"}, or give baton another port with BATON_PORT=${wanted + 1}`, `lsof -nP -iTCP:${wanted} -sTCP:LISTEN`);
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
  if (access.state === "readable") return pass("chrome-profiles", "readable", "baton can read your Chrome profiles from here, to list them and their sites");
  if (access.state === "missing") return off("chrome-profiles", "none yet", `There are no Chrome profiles in ${w.chromeDir} yet`, "open -a 'Google Chrome'");
  const { name, agentApp } = access.host;
  const denied = chromeDeniedMessage(w.chromeDir, name);
  if (!agentApp) return manual("chrome-profiles", `${name} has no Full Disk Access`, `${denied}. baton import needs it`, `In System Settings, Privacy & Security, Full Disk Access, turn on ${name}, then quit and reopen it`, FULL_DISK_ACCESS);
  return off(
    "chrome-profiles",
    `${name} has no Full Disk Access`,
    `${denied}. Only listing your profiles and sites from ${name} needs it. Run baton import yourself in a terminal that has Full Disk Access: from one without it, every Chrome file is unreadable`,
    FULL_DISK_ACCESS,
  );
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
    return manual("sign-ins", "cookies unreadable", `The agent browser's cookies cannot be read (${dropped.message} in ${cookies}), so the agent Chrome starts with none`, "Run baton stop, then baton import again for the sites you need", "baton stop && baton import --only github.com");
  if (dropped.length) {
    const sites = importableSites(dropped);
    return manual(
      "sign-ins",
      `${cookieCount(dropped.length)} the agent Chrome will delete`,
      `${cookieCount(dropped.length)} in the agent browser ${dropped.length === 1 ? "uses" : "use"} a key the agent Chrome does not read, so it deletes them and the other cookies of their sites when it starts, and those sites sign the agent out. If they come back after an import, this Chrome version ignores the switch that turns its second cookie key off: run baton update`,
      sites.length ? "Quit the agent Chrome and import those sites again" : "Sign in to those sites again in the agent browser",
      sites.length ? `baton stop && baton import --only ${sites.join(",")}` : null,
    );
  }
  const record = readImportRecord(w.p.imported);
  if (record) return pass("sign-ins", `imported ${day(record.at)} from ${record.from}`, `The agent browser has sign-ins imported from your Chrome profile "${record.from}" on ${record.at}`);
  return off("sign-ins", "none imported", "The agent browser has none of your sign-ins; copy a site's sign-in yourself in Terminal, not through an agent", "baton import --only github.com");
}

/** @param {string} id */
function labelOf(id) {
  return LABELS[id] ?? AGENTS.find((a) => id === a.id || id === `skill:${a.id}`)?.name ?? id;
}

/** @param {Where} w @returns {Probe[]} */
function probes(w) {
  /** @type {[string, Finding | Promise<Finding>][]} */
  const rows = [["chrome", chrome(w)], ["install", install()], ...links(w).map((f) => /** @type {[string, Finding]} */ ([f.check.id, f])), ["path", onPath(w)], ["port", port(w)], ["chrome-profiles", chromeProfiles(w)], ["sign-ins", signIns(w)]];
  return rows.map(([id, finding]) => ({ id, label: labelOf(id), finding: Promise.resolve(finding) }));
}

/** @param {Where} w @param {(e: DoctorEvent) => void} report @returns {Promise<Finding[]>} */
async function examine(w, report) {
  const all = probes(w);
  report({ kind: "checking", checks: all.map(({ id, label }) => ({ id, label })) });
  return Promise.all(
    all.map(({ finding }) =>
      finding.then((f) => {
        report({ kind: "checked", check: f.check, brief: f.brief });
        return f;
      }),
    ),
  );
}

/** @param {Where} w @param {{ fix: boolean, report?: (e: DoctorEvent) => void }} opts */
export async function doctor(w, { fix, report = () => {} }) {
  let found = await examine(w, report);
  /** @type {string[]} */
  const fixed = [];
  /** @type {string[]} */
  const restart = [];
  if (fix) {
    const broken = found.filter((f) => f.repair);
    if (broken.length) report({ kind: "fixing", ids: broken.map((f) => f.check.id) });
    for (const { check, repair } of broken) {
      if (!repair) continue;
      const app = repair().restart;
      fixed.push(check.id);
      if (app && !restart.includes(app)) restart.push(app);
    }
    if (fixed.length) found = await examine(w, report);
  }
  const checks = found.map((f) => f.check);
  return { ok: checks.every((c) => c.status !== "fail"), checks, fixed, restart };
}

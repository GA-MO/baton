// @ts-check

import { platform } from "./platform/index.js";
import { ADDED, Board, DANGER, GLOW, LIVE, Term, fit, defang, wrap } from "./ui.js";

const COOKIES_DROPPED = platform.signIns.copied ? platform.signIns.dropped : platform.signIns.why;

/** @param {string} iso */
const localMinute = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

const FIX = "baton doctor --fix";

/** @param {Term} t @param {string} message */
export function errorLines(t, message) {
  if (t.forPerson) return ["", ...t.alarm(defang(message)), ""];
  if (!t.stream.isTTY) return [`baton: ${message}`];
  const said = `baton: ${message}`;
  const [first] = wrap(said, t.width);
  const rest = said.slice(first.length).trim();
  return [first, ...(rest ? wrap(rest, t.width - 7).map((l) => `       ${l}`) : [])];
}

/** @param {Term} t @param {string} latest @param {string} version */
export function noticeLines(t, latest, version) {
  if (!t.forPerson) return [`baton: Baton ${latest} is available (this is ${version}). Run baton update to install it.`];
  const [first, ...rest] = wrap(`Baton ${latest} is available (this is ${version}). Run baton update to install it.`, t.width - 4);
  return ["", `  ${t.gradient("◍")} ${first}`, ...rest.map((l) => `    ${l}`)];
}

/** @param {Term} t @param {string} version */
export function versionLines(t, version) {
  const [, line] = t.heading("version", version);
  return t.forPerson && line.includes(version) ? ["", line, ""] : [version];
}

/** @typedef {import("./doctor.js").DoctorEvent} DoctorEvent */
/** @typedef {import("./doctor.js").Check} Check */

/** @param {Term} t @param {string} version */
export function doctorView(t, version) {
  t.print(t.heading("doctor", version));
  /** @type {Board | null} */
  let board = null;
  /** @type {Map<string, string>} */
  const labels = new Map();
  /** @param {DoctorEvent} e */
  const report = (e) => {
    if (e.kind === "checking") {
      const same = board && e.checks.length === board.channels.length && e.checks.every((c, i) => board?.channels[i].key === c.id);
      if (board && same) for (const c of e.checks) board.begin(c.id);
      else {
        board?.close();
        for (const c of e.checks) labels.set(c.id, c.label);
        board = new Board(t, e.checks.map((c) => ({ key: c.id, label: c.label })), { oneLine: true }).open();
      }
    } else if (e.kind === "fixing") for (const id of e.ids) board?.begin(id, "fixing…");
    else settle(board, e.check, e.brief);
  };
  /** @param {{ ok: boolean, checks: Check[], fixed: string[], restart: string[] }} r */
  const done = (r) => {
    board?.close();
    const failing = r.checks.filter((c) => c.status === "fail");
    const fixable = failing.filter((c) => c.status === "fail" && c.auto).length;
    const verdict = failing.length === 0 ? "Nothing is missing that baton needs." : `${failing.length} of ${r.checks.length} checks want attention — the arrows above say what to do.`;
    const hints = [
      ...(fixable ? [`${FIX} fixes ${fixable === failing.length ? (fixable === 1 ? "it" : "them all") : `${fixable} of them`}.`] : []),
      ...(r.fixed.length ? [`Fixed ${r.fixed.map((id) => labels.get(id) ?? id).join(", ")}.`] : []),
    ];
    t.print(t.closing(verdict, hints, r.restart.map((app) => `Quit and reopen ${app} to load Baton.`)));
  };
  const abandon = () => board?.abandon();
  return { report, done, abandon };
}

/** @param {Board | null} board @param {Check} c @param {string} brief */
function settle(board, c, brief) {
  if (!board) return;
  if (c.status === "pass") board.pass(c.id, defang(brief));
  else if (c.status === "off") board.skip(c.id, defang(brief), "to turn it on:", defang(c.command));
  else board.fail(c.id, defang(brief), defang(c.fix), c.command && !c.auto ? defang(c.command) : "");
}

/** @param {Term} t @param {string} version @param {string} name @param {string} label @param {string} doing */
export function progress(t, version, name, label, doing) {
  t.print(t.heading(name, version));
  return new Board(t, [{ key: "it", label }]).open().begin("it", doing);
}

/** @param {Term} t @param {string} version @param {Awaited<ReturnType<typeof import("./status.js").status>>} s */
export function statusLines(t, version, s) {
  const b = s.browser;
  const state = b.state === "running" ? t.ink(ADDED, "✔") : b.state === "stopped" ? t.dim("–") : t.ink(DANGER, "✘");
  const hang = s.lastRenderHang;
  /** @type {[string, string][]} */
  const facts = [
    [`${state} Agent Chrome`, b.state === "running" ? `running · pid ${b.pid} · port ${b.port}${b.rssMB === null ? "" : ` · ${b.rssMB} MB`}` : `${b.state} · port ${b.port}`],
    ["  Home", s.home],
  ];
  if (s.imported) facts.push(["  Sign-ins", defang(`from "${s.imported.from}" on ${localMinute(s.imported.at)}`)]);
  if (hang) facts.push(["  Render hang", defang("error" in hang ? `unknown: ${hang.error}` : `${hang.at} · ${hang.file}`)]);
  const name = Math.max(8, Math.floor(t.width * 0.4) - 6);
  const spaces = s.spaces.map((sp) => /** @type {[string, string]} */ ([`${spaceGlyph(t, sp.state)} ${sp.id}  ${fit(defang(sp.name), name)}`, `${sp.state}${sp.pages.length ? ` · ${defang(sp.pages.map((pg) => pg.label).join(" "))}` : ""}`]));
  const plain = { left: (/** @type {string} */ x) => x, right: (/** @type {string} */ x) => t.dim(x) };
  return [
    ...t.heading("status", version),
    ...t.pairs(facts, plain),
    "",
    ...(spaces.length ? [...t.say("Task spaces", (x) => t.dim(x)), ...t.pairs(spaces, plain)] : t.say("No task spaces.", (x) => t.dim(x))),
    "",
  ];
}

/** @param {Term} t @param {string} state */
function spaceGlyph(t, state) {
  if (state === "running") return t.ink(LIVE, "●");
  if (state === "waiting") return t.ink(GLOW, "●");
  return t.dim("●");
}

/** @param {Term} t @param {Board} board @param {{ pid: number, port: number }} s @param {string} home */
export function startDone(t, board, s, home) {
  board.pass("it", `running · pid ${s.pid} · port ${s.port}`).close();
  t.print(["", ...t.pairs([["home", home]], { left: (x) => t.dim(x), right: (x) => t.dim(x) }), ""]);
}

/** @param {Term} t @param {string} version @param {{ dir: string, name: string, lastUsed?: boolean }[]} profiles */
export function profilesLines(t, version, profiles) {
  const rows = profiles.map((p) => /** @type {[string, string]} */ ([defang(p.dir), `${defang(p.name)}${p.lastUsed ? "  · last used" : ""}`]));
  return [...t.heading("profiles", version), ...(rows.length ? t.pairs(rows, { left: (x) => x, right: (x) => t.dim(x) }) : t.say("No Chrome profiles here.", (x) => t.dim(x))), ""];
}

/** @param {Term} t @param {string} version @param {{ domain: string, visits: number, lastVisit: string }[]} sites */
export function sitesLines(t, version, sites) {
  const width = Math.max(1, ...sites.map((s) => String(s.visits).length));
  const rows = sites.map((s) => /** @type {[string, string]} */ ([defang(s.domain), `${String(s.visits).padStart(width)}  ${localMinute(s.lastVisit)}`]));
  const head = sites.length ? t.say(`${sites.length} ${sites.length === 1 ? "site" : "sites"}, most visited first: visits and the last visit`, (x) => t.dim(x)).concat("") : [];
  return [...t.heading("sites", version), ...head, ...(rows.length ? t.pairs(rows, { left: (x) => x, right: (x) => t.dim(x) }) : t.say("No visits in that time.", (x) => t.dim(x))), ""];
}

/** @typedef {{ id: string, name: string, kind: string, detected: boolean, installed: boolean, via?: string, path: string, target?: string | null }} AgentRow */

/** @param {Term} t @param {string} version @param {AgentRow[]} agents */
export function agentsLines(t, version, agents) {
  t.print(t.heading("agents", version));
  const board = new Board(t, agents.map((a) => ({ key: a.id, label: a.name })), { oneLine: true });
  for (const a of agents) {
    const what = a.kind === "skill" ? "skill" : "MCP server";
    if (a.installed) board.pass(a.id, `${what} installed${a.via === "extension" ? " (extension)" : ""} · ${a.path}`);
    else board.skip(a.id, a.detected ? `found, ${what} not installed` : `not found on ${platform.machine}`);
  }
  board.close();
  t.print([""]);
}

/** @typedef {{ id: string, result: "installed" | "unchanged" | "conflict", path: string, restart: string | null }} SetupRow */

/** @param {Term} t @param {string} version @param {{ agents: SetupRow[], cli: { path: string, result: SetupRow["result"] } | null }} r @param {(id: string) => string} nameOf */
export function setupLines(t, version, r, nameOf) {
  t.print(t.heading("setup", version));
  const rows = [...r.agents.map((a) => ({ key: a.id, label: nameOf(a.id), result: a.result, path: a.path })), ...(r.cli ? [{ key: "cli", label: "Command", result: r.cli.result, path: r.cli.path }] : [])];
  if (!rows.length) {
    t.print([...t.alarm("No agent found; name one with --agents claude-code,codex,cursor,grok,claude-desktop"), ""]);
    return;
  }
  const board = new Board(t, rows.map(({ key, label }) => ({ key, label })));
  for (const row of rows) {
    if (row.result === "installed") board.pass(row.key, `linked · ${row.path}`);
    else if (row.result === "unchanged") board.pass(row.key, `already in place · ${row.path}`);
    else board.fail(row.key, `${row.path} is not baton's, so it was left alone`, "move it aside, then run baton setup again");
  }
  board.close();
  const restart = r.agents.flatMap((a) => (a.restart ? [`Quit and reopen ${a.restart} to load Baton.`] : []));
  const failing = rows.filter((row) => row.result === "conflict").length;
  t.print(t.closing(failing ? `${failing} of ${rows.length} could not be linked.` : "Baton is linked.", [], restart));
}

/** @typedef {{ name: string, unit: string, status: "imported", count: number, undecryptable?: number } | { name: string, unit: string, status: "absent" } | { name: string, unit: string, status: "unavailable", why: string }} ImportItem */

/** @param {Term} t @param {Board} board @param {{ perDomain: Map<string, number>, items: ImportItem[], destination: string }} r @param {{ kind: "all", except: string[] } | { kind: "only", domains: string[] }} filter */
export function importDone(t, board, r, filter) {
  const scope = filter.kind === "all" ? `every site${filter.except.length ? ` except ${filter.except.join(", ")}` : ""}` : filter.domains.join(", ");
  board.pass("it", scope).close();
  const items = new Board(t, r.items.map((i) => ({ key: i.name, label: i.unit })));
  for (const i of r.items) {
    if (i.status === "imported") {
      if (i.undecryptable) items.fail(i.name, `${i.count} copied; ${i.undecryptable} left out`, `the agent Chrome cannot decrypt them: ${COOKIES_DROPPED}. Sign in to those sites in the agent browser instead`);
      else items.pass(i.name, `${i.count} copied`);
    } else if (i.status === "unavailable") items.skip(i.name, "not copied, left unchanged", i.why);
    else items.skip(i.name, "not in this Chrome profile, left unchanged");
  }
  t.print([""]);
  items.close();
  const perDomain = [...r.perDomain].map(([d, n]) => /** @type {[string, string]} */ ([d, String(n)]));
  if (perDomain.length) t.print(["", ...t.say("Cookies per site", (x) => t.dim(x)), ...t.pairs(perDomain, { left: (x) => x, right: (x) => t.dim(x) })]);
  t.print(t.closing(`Imported into ${r.destination}`));
}

/** @param {Term} t @param {string} version @param {string} name @param {{ id: number, control: string | null, targetId?: string }} r */
export function spaceLines(t, version, name, r) {
  const said =
    r.control === "user"
      ? `Space ${r.id} is yours. baton space ${r.id} release gives it back.`
      : r.control === "stopped"
        ? `Space ${r.id} is stopped for good.`
        : `Space ${r.id} is the agent's.`;
  return [...t.heading(`space ${name}`, version), ...t.say(said), ...(r.targetId ? t.say(`showing ${r.targetId}`, (x) => t.dim(x)) : []), ""];
}

/** @param {Term} t @param {string} version @param {import("./actions.js").ActionLine[]} lines */
export function actionsLines(t, version, lines) {
  const today = new Date().toDateString();
  const rows = lines.map((l) => /** @type {[string, string]} */ ([new Date(l.t).toDateString() === today ? new Date(l.t).toLocaleTimeString("en-GB") : `${localMinute(l.t).slice(0, 10)} ${new Date(l.t).toLocaleTimeString("en-GB")}`, `${l.outcome === "ok" ? t.ink(ADDED, "✔") : t.ink(DANGER, "✘")} ${defang(`${l.page} ${l.action}${l.target ? ` ${l.target}` : ""}`)}${l.outcome === "ok" ? "" : ` ${t.ink(DANGER, defang(l.outcome))}`}`]));
  return [...t.heading("space actions", version), ...(rows.length ? t.pairs(rows, { left: (x) => t.dim(x), right: (x) => x }) : t.say("The agent has not acted in this space yet.", (x) => t.dim(x))), ""];
}

/** @param {Term} t @param {string} version @param {{ label: string, url: string, width: number, height: number, cursor?: { x: number, y: number } | null }} shot */
export function previewLines(t, version, shot) {
  /** @type {[string, string][]} */
  const facts = [["Page", defang(`${shot.label} · ${shot.url}`)], ["Image", `${shot.width}x${shot.height} JPEG (--json gives the data)`]];
  if (shot.cursor) facts.push(["Last click", `${shot.cursor.x},${shot.cursor.y}`]);
  return [...t.heading("space preview", version), ...t.pairs(facts, { left: (x) => x, right: (x) => t.dim(x) }), ""];
}

/** @param {Term} t @param {string} version @param {string} name @param {boolean} on @param {string} said */
export function settingLines(t, version, name, on, said) {
  const [first, ...rest] = wrap(said, t.width - 5);
  return [...t.heading(name, version), `  ${on ? t.ink(ADDED, "✔") : t.dim("–")}  ${first}`, ...rest.map((l) => `     ${l}`), ""];
}

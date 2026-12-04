// @ts-check

import { platform } from "./platform/index.js";
import { ACCENT, Term, defang } from "./ui.js";
import { errorLines } from "./views.js";

const TAGLINE = "drive your own local Google Chrome from agent scripts";

/** @typedef {{ name: string, rows: [string, string][], about: string }} Command */

/** @type {{ title: string, commands: Command[] }[]} */
const SECTIONS = [
  {
    title: "Browser",
    commands: [
      {
        name: "run",
        rows: [
          ["baton run [-e '<code>'] [--timeout <ms>]", "run a script from -e or a heredoc on stdin"],
          ["baton run --files <dir>", "only the Baton API; its files stay in <dir>"],
        ],
        about:
          "Runs a script from -e or from stdin (heredoc), and starts the agent Chrome if it is not running. --timeout ends it after that many milliseconds (default 120000). With --files, the script sees only the Baton API and its files stay in <dir>, an absolute directory, as for Claude Desktop.",
      },
      { name: "mcp", rows: [["baton mcp", "serve Baton to Claude Desktop over MCP"]], about: "Serves Baton to Claude Desktop and Cowork over MCP on stdin and stdout. Claude starts it; you do not run it yourself." },
      {
        name: "start",
        rows: [["baton start | stop", "start or stop the agent Chrome"]],
        about: "start opens the agent Chrome in the background with no windows, and does nothing if it already runs; baton run starts it on demand. stop closes it, and does nothing if it is not running.",
      },
      {
        name: "status",
        rows: [["baton status", "the agent Chrome and its task spaces"]],
        about:
          "Shows whether the agent Chrome runs, its pid, port and memory, the task spaces with their pages, the last import, and when baton last restarted a Chrome that stopped rendering. Like every baton run, it first finishes the task spaces nobody needs any more.",
      },
    ],
  },
  {
    title: "Sign-ins",
    commands: [
      {
        name: "import",
        rows: [
          ["baton import --only <domain,...>", `copy chosen sites' ${platform.signIns.copied ? "sign-ins" : "data"} from your Chrome`],
          ["baton import --all [--except <domain,...>]", "copy every site but the excepted domains"],
          ["baton import [--from <dir>] [--stop-browser]", "from another profile; stop the agent first"],
        ],
        about:
          `Copies the ${platform.signIns.copied ? "cookies, " : ""}history, bookmarks, icons and IndexedDB of the sites you name (--only) or of every site but the excepted ones (--all --except) from your Chrome profile (--from, default Default) into the agent's.${platform.signIns.copied ? "" : ` Sign-ins stay behind: ${platform.signIns.why}. ${platform.signIns.instead}.`} Run imports yourself ${platform.importWhere}. The agent Chrome must be stopped: --stop-browser stops it first.`,
      },
      { name: "profiles", rows: [["baton profiles", "your Chrome profiles and their names"]], about: "Lists your Chrome profile directories, their names, and the one Chrome used last." },
      {
        name: "sites",
        rows: [["baton sites [--from <dir>] [--days N] [--limit N]", "the sites you visit most, by domain"]],
        about:
          `Lists the sites you visited in the last --days (default 90), grouped by domain (www.ktb.co.th counts as ktb.co.th), most visited first, up to --limit (default 200). It reads a private copy of your History, ${platform.historyWhileOpen}.`,
      },
    ],
  },
  {
    title: "Task spaces",
    commands: [
      {
        name: "space",
        rows: [
          ["baton space <id> takeover | release", "take a space from its agent, or give it back"],
          ["baton space <id> stop | show", "end the task for good, or bring it forward"],
          ["baton space <id> actions [--since <time>]", "what the agent did there, never typed text"],
          ["baton space <id> preview [--width 960]", "a JPEG of its latest page, without raising it"],
          ["baton space <id> watch [--width 960] --json", "follow it: one JSON event per line"],
        ],
        about:
          "takeover takes a task space from its agent: its next browser call fails with a hard stop (exit 5). release gives it back. stop ends the task and closes its pages; it cannot be undone. show brings its first window to the front, the only command that moves focus. actions lists what the agent did in a running space: each action, its target and outcome, never the text it typed (--since takes a time such as 2026-10-15T09:30:00Z). preview captures its latest page as a JPEG without bringing it forward (--width from 16 to 4096 pixels). watch prints one JSON event per line (state, new actions, previews) until the space finishes or stdin closes.",
      },
    ],
  },
  {
    title: "Setup",
    commands: [
      { name: "agents", rows: [["baton agents", `the agents on ${platform.machine} and their Baton link`]], about: "Shows which agents are installed and whether they have Baton: the skill for coding agents, the MCP server for Claude Desktop." },
      {
        name: "setup",
        rows: [["baton setup [--agents <id,...>] [--cli]", "link Baton into your agents, and the command"]],
        about:
          `Links the baton skill into each coding agent found and adds the Baton MCP server to Claude Desktop's config. --agents picks from claude-code, codex, cursor, grok and claude-desktop instead of every agent found. --cli also writes ${platform.commandShown}.`,
      },
      {
        name: "doctor",
        rows: [["baton doctor [--fix]", `check ${platform.machine}; --fix repairs baton's parts`]],
        about:
          `Checks Google Chrome, the installed Node.js, ${platform.commandShown}, PATH, each agent's link, the agent Chrome's port, access to your Chrome profiles and your imported sign-ins, and says how to fix each. --fix repairs what baton owns (its links and command, Desktop entries it wrote, ${platform.shellPath.adds}), checks again and names what to quit and reopen. It exits 1 while a check fails.`,
      },
      {
        name: "update",
        rows: [["baton update [--auto-check on|off]", "install the newest baton; set the daily check"]],
        about:
          "Installs the newest baton and the Node.js it runs on, after checking the download's signature. --auto-check on or off turns the daily background check for a newer version on or off.",
      },
      {
        name: "overlay",
        rows: [["baton overlay [--cursor on|off]", "show or set the agent's pointer in its pages"]],
        about: "Shows the in-page overlay's setting, or turns on or off the pointer that moves to each point the agent clicks, with a ring as it clicks. It is off by default; the edge light and the bar are always on.",
      },
      { name: "--version", rows: [["baton --version", "print this baton's version"]], about: "Prints this baton's version." },
      { name: "help", rows: [["baton help [<command>]", "this list, or everything one command does"]], about: "Lists every command, or with a command name, says everything that command does." },
    ],
  },
];

/** @type {[string, string][]} */
const ENVIRONMENT = [
  ["BATON_HOME", `${platform.homeShown} if unset`],
  ["BATON_PORT", "the agent Chrome's port (default 9333)"],
  ["BATON_NOTIFY=off", "no notification when a script asks for help"],
];

const JSON_NOTE = "--json makes status, profiles, sites, import, space, agents, setup and doctor print JSON.";
const COMMANDS = SECTIONS.flatMap((s) => s.commands);
/** Names a person may type for a command whose rows cover several. */
const ALIASES = /** @type {Record<string, string>} */ ({ stop: "start", version: "--version" });

/** @param {string} name */
const commandNamed = (name) => COMMANDS.find((c) => c.name === (ALIASES[name] ?? name));

/** @param {Term} t */
const paint = (t) => ({ left: (/** @type {string} */ s) => t.ink(ACCENT, s), right: (/** @type {string} */ s) => t.dim(s) });

/** @param {Term} t @param {string} version */
function head(t, version) {
  if (!t.forPerson || t.width < Math.max(t.blockWordmarkWidth, TAGLINE.length) + 2) return [...t.heading("help", version), ...t.say(TAGLINE, (s) => t.dim(s)), ""];
  const gap = t.ruleWidth - TAGLINE.length - version.length;
  const tagline = gap > 1 ? `${t.dim(TAGLINE)}${" ".repeat(gap)}${t.dim(version)}` : t.dim(TAGLINE);
  return ["", ...t.blockWordmark().map((l) => `  ${l}`), "", `  ${tagline}`, t.rule(), ""];
}

/** @param {Term} t @param {string} version */
export function helpLines(t, version) {
  const rows = [...COMMANDS.flatMap((c) => c.rows), ...ENVIRONMENT];
  return [
    ...head(t, version),
    ...SECTIONS.flatMap((s) => [...t.say(s.title, (x) => t.dim(x)), ...t.pairs(s.commands.flatMap((c) => c.rows), paint(t), rows), ""]),
    ...t.say("Environment", (x) => t.dim(x)),
    ...t.pairs(ENVIRONMENT, paint(t), rows),
    "",
    ...t.say(JSON_NOTE, (x) => t.dim(x)),
    ...t.say("baton help <command> for details.", (x) => t.dim(x)),
    "",
  ];
}

/** `baton help <command>`: its rows, then all it does. A name baton does not know gets the whole list. @param {Term} t @param {string} version @param {string} name */
export function commandHelpLines(t, version, name) {
  const c = commandNamed(name);
  if (!c) return [...helpLines(t, version), ...t.say(`baton has no command named ${defang(name)}.`, (x) => t.dim(x)), ""];
  return [...t.heading(`help ${c.name}`, version), ...c.rows.flatMap(([invocation]) => t.say(invocation, (x) => t.ink(ACCENT, x))), "", ...t.say(c.about), ""];
}

/** Agents read what these commands print, so a usage error there still ends in the whole help, as it always has. */
const WHOLE_HELP_AFTER_ERROR = ["run"];

/** @param {Term} t @param {string} version @param {string} message @param {string | undefined} name */
export function usageLines(t, version, message, name) {
  if (!t.forPerson && t.level) return usageLines(new Term(t.stream, { NO_COLOR: "1" }), version, message, name);
  const c = name && !WHOLE_HELP_AFTER_ERROR.includes(name) ? commandNamed(name) : undefined;
  const said = t.forPerson ? ["", ...t.alarm(defang(message))] : errorLines(t, message);
  if (!c) return [...said, ...helpLines(t, version)];
  return [...said, "", ...t.pairs(c.rows, paint(t)), "", ...t.say(`baton help ${c.name} for details.`, (s) => t.dim(s)), ""];
}

// @ts-check
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { Board, LIVE, PEARL, Term, cells, colorLevel, fit, nearest256, defang, shellWrap, wrap } from "../src/ui.js";
import { commandHelpLines, helpLines, usageLines } from "../src/help.js";
import { doctorView, errorLines, noticeLines, versionLines } from "../src/views.js";

const ESC = /\x1b/;

/** @param {number | undefined} columns @param {NodeJS.ProcessEnv} env @param {boolean} [isTTY] */
function terminal(columns, env, isTTY = true) {
  const written = { text: "" };
  const t = new Term({ isTTY, columns, rows: 50, write: (s) => (written.text += s) }, env);
  return { t, written };
}

test("the pearl and the amber are the overlay's --pearl and --live", () => {
  const overlay = fs.readFileSync(new URL("../src/overlay-page.js", import.meta.url), "utf8");
  const hex = (/** @type {import("../src/ui.js").Rgb} */ c) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  assert.match(overlay, new RegExp(`--live: ${hex(LIVE)};`));
  assert.match(overlay, new RegExp(`--pearl: linear-gradient\\(90deg, ${hex(PEARL[0])} [^,]+, ${hex(PEARL[1])} [^,]+, ${hex(PEARL[2])} `));
});

test("colour follows FORCE_COLOR, NO_COLOR, the stream, TERM and COLORTERM", () => {
  const tty = { isTTY: true, write: () => {} };
  const pipe = { isTTY: false, write: () => {} };
  /** @type {[import("../src/ui.js").Stream, NodeJS.ProcessEnv, number][]} */
  const cases = [
    [pipe, { COLORTERM: "truecolor" }, 0],
    [tty, { COLORTERM: "truecolor", NO_COLOR: "1" }, 0],
    [tty, { TERM: "dumb" }, 0],
    [tty, { TERM: "xterm-256color", COLORTERM: "truecolor" }, 3],
    [tty, { TERM: "xterm-256color" }, 2],
    [tty, { TERM: "xterm" }, 1],
    [tty, {}, 1],
    [tty, { TERM: "xterm-256color", NO_COLOR: "" }, 2],
    [tty, { COLORTERM: "truecolor", FORCE_COLOR: "0" }, 0],
    [tty, { COLORTERM: "truecolor", FORCE_COLOR: "false" }, 0],
    [pipe, { FORCE_COLOR: "1" }, 1],
    [pipe, { FORCE_COLOR: "3" }, 3],
    [pipe, { FORCE_COLOR: "yes", TERM: "xterm-256color" }, 2],
    [pipe, { FORCE_COLOR: "-4" }, 1],
  ];
  for (const [stream, env, level] of cases) assert.equal(colorLevel(stream, env), level, JSON.stringify({ tty: stream.isTTY, env }));
});

test("a 256-colour terminal gets the nearest cube or grey: amber stays amber and the pearl stays pale", () => {
  assert.equal(nearest256(LIVE), 215, "#f0b45c → #ffaf5f");
  assert.deepEqual(PEARL.map(nearest256), [251, 255, 153], "#bcc0ca grey, #feeae1 near white, #c0cef2 pale blue");
  const { t } = terminal(100, { TERM: "xterm-256color" });
  assert.equal(t.ink(LIVE, "x"), "\x1b[38;5;215mx\x1b[0m");
  const basic = terminal(100, { TERM: "xterm" }).t;
  assert.equal(basic.ink(LIVE, "x"), "\x1b[33mx\x1b[0m", "16 colours: yellow");
  assert.equal(basic.gradient("BATON"), basic.ink(PEARL[0], "BATON"), "no per-letter ramp below 256 colours");
  const truecolor = terminal(100, { COLORTERM: "truecolor" }).t;
  assert.equal(truecolor.ink(LIVE, "x"), "\x1b[38;2;240;180;92mx\x1b[0m");
});

test("help fits 40, 80 and 120 columns, keeps every command, and is plain text without a colour terminal", () => {
  for (const columns of [40, 80, 120]) {
    for (const env of [{ COLORTERM: "truecolor" }, { NO_COLOR: "1" }]) {
      const { t } = terminal(columns, env);
      const lines = helpLines(t, "0.3.1");
      for (const line of lines) assert.ok(cells(line) < columns, `${columns} columns: ${JSON.stringify(line)}`);
      const flat = lines.join(" ").replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");
      for (const flag of ["--timeout", "--files", "--only", "--from", "--all", "--except", "--stop-browser", "--days", "--limit", "takeover", "release", "show", "actions", "--since", "preview", "watch", "--agents", "--cli", "--fix", "--auto-check", "--cursor", "--version", "BATON_HOME", "BATON_PORT", "BATON_NOTIFY"])
        assert.ok(flat.includes(flag), `${columns} columns lists ${flag}`);
      assert.equal(ESC.test(lines.join("\n")), "COLORTERM" in env);
    }
  }
  const { t } = terminal(undefined, {}, false);
  assert.equal(t.width, 79, "a pipe lays out for 80 columns");
});

test("a usage error names the problem and shows that command's rows; plain text keeps the baton: prefix", () => {
  const plain = usageLines(terminal(80, {}, false).t, "0.3.1", "--days must be a positive whole number", "sites").join("\n");
  assert.match(plain, /^baton: --days must be a positive whole number\n\n {2}baton sites \[--from <dir>\]/);
  assert.doesNotMatch(plain, /baton doctor/, "only the rows of sites");
  const styled = usageLines(terminal(80, { COLORTERM: "truecolor" }).t, "0.3.1", "unknown command \"x\"", "x").join("\n");
  assert.match(styled, /✘.* unknown command "x"/);
  assert.match(styled, /Task spaces/, "an unknown command gets the whole help");
  const run = usageLines(terminal(80, {}, false).t, "0.3.1", "no script: pass -e '<code>' or a heredoc on stdin", "run").join("\n");
  assert.match(run, /^baton: no script: pass -e '<code>' or a heredoc on stdin\n[\s\S]*Task spaces[\s\S]*baton doctor/, "run keeps its message line and the whole help after it");
});

test("a board that is not live prints its finished rows once, with no spinner or cursor movement", () => {
  const { t, written } = terminal(80, { NO_COLOR: "1" });
  const board = new Board(t, [{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }]).open();
  board.begin("a").begin("b");
  assert.equal(written.text, "", "nothing while it runs");
  board.pass("a", "fine").fail("b", "broken", "do this", "baton stop").close();
  assert.equal(written.text, "  [1/2]  ✔  Alpha  fine\n  [2/2]  ✘  Beta   broken\n            ↳ do this\n              baton stop\n");
});

test("a live board draws an amber spinner, repaints in place, and gives the cursor back", () => {
  const { t, written } = terminal(80, { COLORTERM: "truecolor" });
  const board = new Board(t, [{ key: "a", label: "Alpha" }]).open();
  assert.ok(written.text.startsWith("\x1b[?25l"), "hides the cursor");
  assert.ok(written.text.includes("\x1b[38;2;240;180;92m⠋"), "amber spinner");
  board.pass("a", "fine").close();
  assert.ok(written.text.includes("\x1b[1A\r\x1b[0J"), "rewinds over its row");
  assert.ok(written.text.endsWith("\x1b[?25h"), "shows the cursor again");
});

test("doctor's rows fit 40, 80 and 120 columns with long details and commands", () => {
  for (const columns of [40, 80, 120]) {
    const { t, written } = terminal(columns, { NO_COLOR: "1" });
    const view = doctorView(t, "0.3.1");
    view.report({ kind: "checking", checks: [{ id: "chrome-profiles", label: "Chrome profiles" }, { id: "sign-ins", label: "Sign-ins" }] });
    const long = { id: "chrome-profiles", status: /** @type {const} */ ("off"), detail: "macOS does not let Claude read Google Chrome's profiles in /Users/someone/Library/Application Support/Google/Chrome. Give Claude Full Disk Access", command: 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"' };
    const sites = { id: "sign-ins", status: /** @type {const} */ ("fail"), detail: "14 cookies in the agent browser use a key the agent Chrome does not read", fix: "Quit the agent Chrome and import those sites again", command: "baton stop && baton import --only example-dev.test,example.co.th,line.me,linkedin.com,trello.com,twitter.com", auto: false };
    view.report({ kind: "checked", check: long, brief: "Claude has no Full Disk Access" });
    view.report({ kind: "checked", check: sites, brief: "14 cookies the agent Chrome will delete" });
    view.done({ ok: false, checks: [long, sites], fixed: [], restart: [] });
    for (const line of written.text.split("\n")) assert.ok(cells(line) < columns, `${columns} columns: ${JSON.stringify(line)}`);
    assert.match(written.text.replace(/\s+/g, " "), /◍ 1 of 2 checks want attention — the arrows above say what to do\./);
  }
});

test("a wrapped command pastes back as the same words in zsh", { skip: process.platform === "win32" && "zsh is the shell of macOS, not of Windows" }, () => {
  const commands = [
    "baton stop && baton import --only example-dev.test,example.co.th,line.me,linkedin.com,trello.com,twitter.com",
    'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"',
    "grep -sn PATH ~/.zprofile ~/.zshrc ~/.zlogin",
    "open -a 'Google Chrome'",
  ];
  /** @param {string} text */
  const words = (text) => execFileSync("/bin/zsh", ["-fc", `f(){ print -rl -- "$@" }; f ${text.replace(/&&/g, "\\&\\&")}`], { encoding: "utf8" });
  for (const command of commands) {
    for (const width of [24, 30, 40, 60]) {
      const lines = shellWrap(command, width);
      if (!command.includes("'")) for (const line of lines) assert.ok(cells(line) <= width, `${width}: ${line}`);
      assert.equal(words(lines.join("\n")), words(command), `${command} at ${width}`);
    }
  }
});

test("wrap, fit and cells hold up on empty, huge, wide and hostile text", () => {
  assert.deepEqual(wrap("", 20), [""]);
  assert.deepEqual(wrap("abc", 0), ["a", "b", "c"], "a width below one still ends");
  const huge = "x".repeat(10_000);
  assert.ok(wrap(huge, 50).every((l) => cells(l) <= 50));
  assert.equal(cells("ที่นี่"), 2, "Thai vowel and tone marks take no cell");
  assert.equal(cells("漢字"), 4, "CJK takes two cells each");
  assert.equal(cells("\x1b[31mred\x1b[0m"), 3);
  assert.equal(fit("漢字漢字", 5), "漢字…");
  assert.equal(fit("short", 10), "short");
  assert.equal(defang("evil\x1b]0;title\x07\x1b[2Jname\nnext"), "evil�]0;title��[2Jname next");
  const { t } = terminal(10, { COLORTERM: "truecolor" });
  for (const line of t.heading("space takeover", "0.3.1")) assert.ok(cells(line) < 10, JSON.stringify(line));
});

test("a doctor fix command on the board pastes as the same words at 40, 80 and 120 columns, indent and all", { skip: process.platform === "win32" && "zsh is the shell of macOS, not of Windows" }, () => {
  const commands = [
    'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"',
    "baton stop && baton import --only example-dev.test,example.co.th,line.me,linkedin.com,trello.com,twitter.com",
  ];
  /** @param {string} text */
  const words = (text) => execFileSync("/bin/zsh", ["-fc", `f(){ print -rl -- "$@" }; f ${text.replace(/&&/g, "\\&\\&")}`], { encoding: "utf8" });
  for (const columns of [40, 80, 120]) {
    for (const command of commands) {
      const { t } = terminal(columns, { NO_COLOR: "1" });
      const board = new Board(t, [{ key: "a", label: "Chrome profiles" }, { key: "b", label: "Sign-ins" }]);
      board.fail("a", "", "", command).pass("b", "fine");
      const lines = board.block();
      const shown = lines.slice(1, lines.findIndex((l) => l.includes("Sign-ins")));
      for (const line of lines) assert.ok(cells(line) < columns, `${columns}: ${line}`);
      assert.equal(words(shown.join("\n")), words(command), `${columns}: ${shown.join("\n")}`);
    }
  }
});

test("in a pipe, FORCE_COLOR still leaves --version, errors and the notice in the plain form scripts read", () => {
  const { t } = terminal(undefined, { FORCE_COLOR: "1" }, false);
  assert.ok(t.level > 0);
  assert.deepEqual(versionLines(t, "0.3.1"), ["0.3.1"]);
  assert.deepEqual(errorLines(t, "no such space"), ["baton: no such space"]);
  assert.deepEqual(noticeLines(t, "0.3.2", "0.3.1"), ["baton: Baton 0.3.2 is available (this is 0.3.1). Run baton update to install it."]);
  assert.deepEqual(versionLines(terminal(30, { COLORTERM: "truecolor" }).t, "0.3.1"), ["0.3.1"], "too narrow for the heading: the bare version");
});

test("a long error on a terminal without colour wraps under itself and keeps every word", () => {
  const message = Array.from({ length: 30 }, (_, i) => `word${String(i).padStart(2, "0")}`).join(" ");
  for (const columns of [40, 60, 80]) {
    const lines = errorLines(terminal(columns, { NO_COLOR: "1" }).t, message);
    for (const line of lines) assert.ok(cells(line) < columns, line);
    assert.equal(lines.join(" ").replace(/\s+/g, " "), `baton: ${message}`);
  }
});

test("a warning on stderr while the board spins lands above the board, which draws again under it", (t) => {
  const { t: term, written } = terminal(80, { COLORTERM: "truecolor" });
  const said = { text: "" };
  const hadTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
  t.after(() => (hadTTY ? Object.defineProperty(process.stderr, "isTTY", hadTTY) : delete (/** @type {any} */ (process.stderr)).isTTY));
  t.mock.method(process.stderr, "write", (/** @type {string} */ chunk) => {
    said.text += chunk;
    return true;
  });
  const fake = process.stderr.write;
  const board = new Board(term, [{ key: "a", label: "Agent Chrome" }]).open();
  const before = written.text.length;
  process.stderr.write("baton: the agent Chrome deletes 3 cookies\n");
  assert.equal(said.text, "baton: the agent Chrome deletes 3 cookies\n");
  const after = written.text.slice(before);
  assert.ok(after.startsWith("\x1b[1A\r\x1b[0J"), "the board steps out of the way first");
  assert.match(after, /Agent Chrome/, "and draws itself again under the warning");
  board.pass("a", "running").close();
  assert.equal(process.stderr.write, fake, "stderr is handed back");
});

test("at 100 columns help gives every command one line with a short blurb, grouped, and still names every flag", () => {
  const { t } = terminal(100, { NO_COLOR: "1" });
  const lines = helpLines(t, "0.3.1");
  const rows = lines.filter((l) => l.startsWith("  baton ") && !l.endsWith("for details."));
  assert.ok(rows.length >= 20, `${rows.length} rows`);
  for (const row of rows) {
    const [, blurb] = row.trim().split(/ {3,}/);
    assert.ok(blurb, `one line: ${row}`);
    assert.ok(blurb.length <= 55, `short: ${blurb}`);
  }
  for (const title of ["Browser", "Sign-ins", "Task spaces", "Setup", "Environment"]) assert.ok(lines.includes(`  ${title}`), title);
  assert.deepEqual(lines.filter((l) => /^ {40}/.test(l)), [], "no blurb wraps onto a second line");
  assert.ok(helpLines(terminal(100, { COLORTERM: "truecolor" }).t, "0.3.1").some((l) => l.includes("█")), "the block wordmark at 100 columns");
  assert.ok(!lines.some((l) => l.includes("█")), "no wordmark where colour is off");
  assert.ok(!helpLines(terminal(100, { FORCE_COLOR: "3" }, false).t, "0.3.1").some((l) => l.includes("█")), "no wordmark in a pipe, even with FORCE_COLOR");
  const edge = helpLines(terminal(56, { COLORTERM: "truecolor" }).t, "0.3.1");
  assert.ok(edge.some((l) => l.includes("█")), "the wordmark from 56 columns");
  for (const line of edge) assert.ok(cells(line) < 56, `56: ${line}`);
  for (const columns of [40, 51, 55]) {
    const narrow = helpLines(terminal(columns, { COLORTERM: "truecolor" }).t, "0.3.1");
    assert.ok(!narrow.some((l) => l.includes("█")), `the ◍ heading at ${columns} columns`);
    for (const line of narrow) assert.ok(cells(line) < columns, `${columns}: ${line}`);
  }
  assert.ok(lines.includes("  baton help <command> for details."));
});

test("baton help <command> keeps the heading and says everything the command does", () => {
  const { t } = terminal(100, { NO_COLOR: "1" });
  const page = commandHelpLines(t, "0.3.1", "import").join("\n");
  assert.match(page, /▸ help import/);
  assert.match(page, /baton import --all \[--except <domain,\.\.\.>\]/);
  assert.match(page.replace(/\s+/g, " "), /--stop-browser stops it first/);
  assert.match(commandHelpLines(t, "0.3.1", "stop").join("\n"), /▸ help start/, "stop is covered by start's page");
  assert.match(commandHelpLines(t, "0.3.1", "nope\x1b[2J").join("\n"), /no command named nope\ufffd\[2J/);
});

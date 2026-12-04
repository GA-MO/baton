# `baton` command reference

`install.sh` installs the `baton` command, with the Node.js it runs on, in `~/.local/share/baton`, and writes `~/.local/bin/baton` (`baton setup --cli`). Add `~/.local/bin` to your PATH if your shell does not find it. The agent API that `baton run` scripts use is in [`skill/SKILL.md`](../skill/SKILL.md).

## Commands

| Command | What it does |
|---|---|
| `baton run [-e '<code>'] [--timeout <ms>] [--files <dir>]` | Runs a script from `-e` or from stdin (heredoc). Starts the browser if needed. With `--files`, the script sees only the Baton API and its files stay in `<dir>`, as for Claude Desktop. |
| `baton start` | Starts the agent Chrome in the background with no windows. Does nothing if it is already running. |
| `baton stop` | Closes the agent Chrome. Does nothing if it is not running. |
| `baton status [--json]` | Shows whether the browser runs, its pid, port, open pages, memory, the task spaces, and when Baton last restarted a Chrome that stopped rendering, with the file that records what it looked like. Like every `baton run`, it first finishes the task spaces nobody needs any more: one nobody used for 30 minutes, and one handed to you whose pages you all closed. |
| `baton import --only <domains> [--from <profile>]` | Copies the listed sites' cookies, history, bookmarks, icons and IndexedDB from your Chrome. Refuses while the agent Chrome runs. |
| `baton import --all [--except <domains>] [--from <profile>]` | Copies the same items for every site except the listed domains. Refuses while the agent Chrome runs. |
| `baton profiles [--json]` | Lists your Chrome profile directories, their names, and the one Chrome used last. |
| `baton sites [--from <profile>] [--days 90] [--limit 200] [--json]` | Lists the sites you visited in the last `--days`, grouped by domain (`www.ktb.co.th` counts as `ktb.co.th`), most visited first. It reads a private copy of your History, so it works while your Chrome runs. |
| `baton space <id> takeover` | Takes a task space from its agent. The agent's next browser call fails with a hard stop (exit 5). Its pages ask "Leave site?" again before you leave unsaved input, as after `handOff()` or while `requestHelp()` waits; you answer it in the agent Chrome window. |
| `baton space <id> release` | Gives the space back. The agent still waits until you tell it to continue in the chat, unless it asked for help with `requestHelp()`; then it carries on at once. The pages stop asking "Leave site?" again. A "Leave site?" still open is answered Stay by a `requestHelp()` that resumes; otherwise answer it in the agent Chrome window, since it holds the agent's next run. |
| `baton space <id> stop` | Ends the task. It closes the space's pages, and the agent's next call fails with a hard stop. It cannot be undone. |
| `baton space <id> show` | Brings the space's first window to the front. It is the only command that moves focus. |
| `baton space <id> actions [--since <time>]` | Lists what the agent did in a running space: each action, its target and outcome, never the text it typed. The list is deleted when the space finishes or is stopped. |
| `baton space <id> preview [--width 960]` | Captures the space's latest page as a JPEG without bringing it forward, with the point of the agent's last click, and without the in-page overlay. Use `--json` to get the image. |
| `baton agents [--json]` | Shows which agents are installed and whether they have Baton: the skill for coding agents, the MCP server for Claude Desktop. |
| `baton doctor [--fix] [--json]` | Checks Google Chrome, the installed Node.js, `~/.local/bin/baton`, PATH, each agent's skill link or Claude Desktop entry, the agent Chrome's port, whether this app may read your Chrome profiles (`off` only in Claude Desktop's shell, where just listing profiles and sites needs it; `fail` in any terminal and wherever baton cannot tell the app, since `baton import` needs it), and whether you imported sign-ins (`fail` while the agent profile holds cookies the agent Chrome cannot decrypt and would delete as it starts, or when its Cookies file is not a database). Each check is `pass`, `fail` or `off` (an optional part not turned on), shown as ✔, ✘ and – in the terminal, one line per check with a few words (`not found in /Applications`, `linked`, `imported 4 Dec from Default`) while `--json` keeps the full sentence in `detail`; a failing row says what to do under its ↳ arrow, with the command to run on the line below, and the last line counts the checks that want attention, and `auto` rows are the ones `--fix` repairs: the skill links, the command, a Desktop entry that starts another baton, and the PATH line. `--fix` then checks again and names what to quit and reopen. Without `--fix` it changes none of your files or links; `--fix` changes only baton's own links and command, Desktop entries baton wrote, and one PATH line in `~/.zprofile`. Doctor exits 1 while a check fails. |
| `baton setup [--agents <ids>] [--cli] [--json]` | Links the skill into each coding agent found: Claude Code (`claude-code`, `~/.claude`), Codex (`codex`, `~/.codex`), and Grok Build (formerly Cursor) in `~/.cursor` (`cursor`) and, for its CLI, `~/.grok` or `$GROK_HOME` when set (`grok`). It adds the Baton server to Claude Desktop's config (`claude-desktop`), and with `--cli` writes `~/.local/bin/baton`. The command and the Claude Desktop entry run the installed baton's own Node.js through `~/.local/share/baton/current`. |
| `baton update` | Checks GitHub for a newer release, downloads `baton-cli.tar.gz`, and installs it, with the Node.js it pins, if its signature matches the key this copy shipped with and the Node.js download matches its SHA-256. Exits 1 with the reason, and changes nothing, when it cannot update or when this copy is a source checkout. |
| `baton update --auto-check on\|off` | Turns the daily background update check on or off. |
| `baton overlay [--cursor on\|off]` | Shows the in-page overlay's setting, or turns on or off the pointer that moves to each point the agent clicks, with a ring as it clicks. Off by default; the edge light and the bar are always on. `--json` prints `{"cursor": false}`. |
| `baton --version` | Prints this copy's version. |
| `baton mcp` | Serves Baton to Claude Desktop and Cowork over MCP on stdin and stdout. Claude starts it; you do not run it yourself. |
| `baton help [<command>]` | Lists every command, one line each in groups (Browser, Sign-ins, Task spaces, Setup). With a command name, such as `baton help import`, it prints that command's usage and everything it does. |

`import`, `profiles` and `sites` read Google Chrome's profile folder, which macOS lets only apps with Full Disk Access read, so give it to the terminal you run them in (see the README's import section).

`status`, `profiles`, `sites`, `import`, `space`, `agents`, `setup` and `doctor` take `--json` for scripts. `doctor --json` prints `{ ok, checks: [{ id, status, detail, fix?, command?, auto? }], fixed, restart }`. With `--json`, an error is printed on stdout as `{ "error": { "code", "message" } }` and the exit code stays the same. `import --json` prints `{ items: { cookies, history, favicons, topSites, bookmarks, indexedDB } }` with a count per item, or null for an item your profile lacks, and adds `undecryptable: { cookies }` when it left out cookies the agent Chrome cannot decrypt. `import --stop-browser` stops the agent Chrome before importing.

## Output

A command a person reads opens with the `◍ B A T O N ▸ <command>` heading and the version, and lays its rows out for the terminal's width; anything too long wraps under its column. A shell command doctor suggests goes on one line when the terminal is wide enough; when it is not, it breaks with ` \` between words and `\` inside a word, whose rest starts at the left edge, so it still pastes as one command. While `doctor`, `start`, `stop`, `import` and `update` work, the rows they wait on show an amber spinner.

Colour follows the terminal: truecolor when `COLORTERM` is `truecolor` or `24bit`, the nearest of 256 colours when `TERM` names 256 colours, 16 colours otherwise. Output to a pipe or a file, `NO_COLOR` set to anything, or `TERM=dumb` gives the same layout as plain text, with no colour codes and no spinner, laid out for 80 columns; errors there are one `baton: <message>` line on stderr. `FORCE_COLOR=1`, `2` or `3` turns colour on where it would be off, and `FORCE_COLOR=0` turns it off. `--json` output, and in a pipe `baton --version`, errors and the new-version notice, stay plain even with `FORCE_COLOR`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Script error |
| 2 | Usage error |
| 3 | Browser unavailable |
| 4 | Task space in use by another run |
| 5 | Hard stop: you took the task space over or stopped it |

## Environment

| Variable | Default | What it sets |
|---|---|---|
| `BATON_HOME` | `~/Library/Application Support/Baton` | Where Baton keeps the agent profile and its state (see Files) |
| `BATON_PORT` | `9333` | The agent Chrome's debugging port on 127.0.0.1 |
| `BATON_UPDATE_URL` | `https://github.com/GA-MO/baton/releases/latest/download/latest.json` | Where baton checks for updates (tests point it at a local server) |
| `BATON_NOTIFY` | on | `off` stops the macOS notification `requestHelp()` shows (title: the site; text: the reason) |
| `BATON_NODE_DIST` | `https://nodejs.org/dist` | Where `baton update` downloads the Node.js a new version pins (tests point it at a local server) |

If another program answers on the port, `baton` refuses to attach to it.

## Example

```bash
baton run <<'EOF'
const task = await taskSpace("check the example page");
const page = task.page("p1");
await page.goto("https://example.com");
console.log(task.spaceId, await page.snapshot());
await task.finish({ keep: [] });
EOF
```

## Files

`BATON_HOME` holds:

| Path | What it holds |
|---|---|
| `user-data/` | The agent Chrome profile |
| `downloads/` | Chrome's download directory |
| `imported/` | The searchable copy of imported history and bookmarks |
| `spaces/` | One JSON record per task space, plus a control file while you have taken it over or stopped it, the live action timeline, and the last snapshot of each page the agent asked a delta for. The timeline and snapshots are deleted when the space finishes. |
| `files/` | The files that scripts from Claude Desktop and Cowork save |
| `cache/` | Node's compile cache |
| `overlay.json` | `{"cursor": true}` after `baton overlay --cursor on` |
| `overlay-listener.json`, `overlay-listener.lock` | The process that puts the overlay in task space pages and answers its buttons: its pid, the Chrome it serves and its version. It starts with the agent Chrome and exits with it. |
| `diagnostics/` | What an agent Chrome that stopped rendering looked like before Baton restarted it, and the new one too when it did not render either. The newest 20 are kept. |

The install keeps its own files in `~/.local/share/baton`:

| Path | What it holds |
|---|---|
| `versions/<version>/` | One installed version: `bin/`, `src/`, `skill/`, `node_modules/`, `updater.pub` (the public key updates are checked with) and `node`, a link to the Node.js it pins. The version in use and the one before it are kept. |
| `node/<version>/` | That Node.js: `bin/node` and its `LICENSE`, from nodejs.org. Only versions a kept baton links to are kept. |
| `current` | A link to the version in use. `~/.local/bin/baton`, the agents' skill links and Claude Desktop's entry go through it. |
| `update-check.json` | When the last update check ran and the newest version it found. |
| `updates.json` | `{"automatic": false}` after `baton update --auto-check off`. |

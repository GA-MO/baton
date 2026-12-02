# `baton` command reference

Baton.app writes the `baton` command to `~/.local/bin/baton` in its onboarding's Agents step (`baton setup --cli`). Add `~/.local/bin` to your PATH if your shell does not find it. The app itself runs the same CLI with `--json`. The agent API that `baton run` scripts use is in [`skill/SKILL.md`](../skill/SKILL.md).

## Commands

| Command | What it does |
|---|---|
| `baton run [-e '<code>'] [--timeout <ms>] [--files <dir>]` | Runs a script from `-e` or from stdin (heredoc). Starts the browser if needed. With `--files`, the script sees only the Baton API and its files stay in `<dir>`, as for Claude Desktop. |
| `baton start` | Starts the agent Chrome in the background with no windows. Does nothing if it is already running. |
| `baton stop` | Closes the agent Chrome. Does nothing if it is not running. |
| `baton status [--json]` | Shows whether the browser runs, its pid, port, open pages, memory, the task spaces, and when Baton last restarted a Chrome that stopped rendering, with the file that records what it looked like. |
| `baton import --only <domains> [--from <profile>]` | Copies the listed sites' cookies, history, bookmarks, icons and IndexedDB from your Chrome. Refuses while the agent Chrome runs. |
| `baton import --all [--except <domains>] [--from <profile>]` | Copies the same items for every site except the listed domains. Refuses while the agent Chrome runs. |
| `baton profiles [--json]` | Lists your Chrome profile directories, their names, and the one Chrome used last. |
| `baton sites [--from <profile>] [--days 90] [--limit 200] [--json]` | Lists the sites you visited in the last `--days`, grouped by domain (`www.ktb.co.th` counts as `ktb.co.th`), most visited first. It reads a private copy of your History, so it works while your Chrome runs. |
| `baton space <id> takeover` | Takes a task space from its agent. The agent's next browser call fails with a hard stop (exit 5). Its pages ask "Leave site?" again before you leave unsaved input, as after `handOff()` or while `requestHelp()` waits; Baton's window shows that question while it shows the space. |
| `baton space <id> release` | Gives the space back. The agent still waits until you tell it to continue in the chat, unless it asked for help with `requestHelp()`; then it carries on at once. The pages stop asking "Leave site?" again. A "Leave site?" still open is answered Stay by Baton's window when it shows the space, or by a `requestHelp()` that resumes; otherwise answer it in the agent Chrome window, since it holds the agent's next run. |
| `baton space <id> stop` | Ends the task. It closes the space's pages, and the agent's next call fails with a hard stop. It cannot be undone. |
| `baton space <id> show` | Brings the space's first window to the front. It is the only command that moves focus. |
| `baton space <id> actions [--since <time>]` | Lists what the agent did in a running space: each action, its target and outcome, never the text it typed. The list is deleted when the space finishes or is stopped. |
| `baton space <id> preview [--width 960]` | Captures the space's latest page as a JPEG without bringing it forward, with the point of the agent's last click. Use `--json` to get the image. |
| `baton agents [--json]` | Shows which agents are installed and whether they have Baton: the skill for coding agents, the MCP server for Claude Desktop. |
| `baton setup [--agents <ids>] [--cli] [--json]` | Links the skill into each coding agent, adds the Baton server to Claude Desktop's config (`claude-desktop`), and with `--cli` writes `~/.local/bin/baton`. |
| `baton mcp` | Serves Baton to Claude Desktop and Cowork over MCP on stdin and stdout. Claude starts it; you do not run it yourself. |
| `baton help` | Prints usage. |

`status`, `profiles`, `sites`, `import`, `space`, `agents` and `setup` take `--json` for the desktop app. With `--json`, an error is printed on stdout as `{ "error": { "code", "message" } }` and the exit code stays the same. `import --stop-browser` stops the agent Chrome before importing.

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
| `diagnostics/` | What an agent Chrome that stopped rendering looked like before Baton restarted it, and the new one too when it did not render either. The newest 20 are kept. |

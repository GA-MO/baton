---
name: verify
description: Run, drive and check this baton checkout on a scratch home and port, apart from the owner's install and agent Chrome. Use in a baton worktree to open a page with your change, take a screenshot, run an e2e script, prove a requestHelp notification went out, and clean up after.
---

# Verify baton

Run every command from the worktree root through `.claude/skills/verify/baton.sh`. It runs this checkout's `bin/baton.js` with `BATON_HOME` in `.twin-scratch/baton/home` and `BATON_PORT` set to `$TWIN_PORT`, so the owner's agent Chrome on 9333 and its home stay untouched. It refuses to run without `TWIN_PORT` or on 9333, so there is nothing to check before the first command. Never run the bare `baton` command: that is the owner's install. This page lists every command the helper takes, so you need no other file, the helper's source included.

## Drive a page

```bash
.claude/skills/verify/baton.sh run <<'EOF'
const task = await taskSpace("verify");
const page = task.page("p1");
await page.goto("https://example.com");
await page.screenshot({ path: `${process.cwd()}/.twin-scratch/example.png` });
console.log(await page.title());
await task.finish({ keep: [] });
EOF
```

The first run starts a scratch agent Chrome. Its window may appear, but it never takes focus. Any baton command works the same way, such as `.claude/skills/verify/baton.sh status`. The script API is in `skill/SKILL.md`. Commands, exit codes and env are in `docs/cli.md`.

Every page of a task space shows the in-page overlay: an edge light and an Agent driving bar with Take over and Stop. `page.screenshot()` leaves it out. To see the page as a person does, save the base64 `data` of `await page.cdp("Page.captureScreenshot", { format: "png" })` instead. `.claude/skills/verify/baton.sh overlay --cursor on` also draws the agent's pointer at each click.

## Run e2e

`.claude/skills/verify/baton.sh e2e act` runs `test/e2e/act.js` on its own scratch home with a free `FIXTURE_PORT`, after stopping the Chrome from "Drive a page". Pick the script for the code you changed (`grep -l <module> test/e2e/*.js`). Its header says what it covers. It prints one JSON line per check and exits 1 if any fails. `.claude/skills/verify/baton.sh e2e overlay` covers the overlay on example.com, github.com and an SPA, presses its buttons as a person would, and writes stills to `.twin-scratch/baton/overlay-e2e`. `test/e2e/windows.js` and `test/e2e/opens.js` take the front from the owner's app for a few seconds, so run them only after changing window or open handling.

`npm test` runs the unit tests. Tests that launch a real Chrome are skipped, and the skip message names the port variable to set.

## Prove a notification went out

`requestHelp()` posts a macOS notification through osascript. Call it with an `until` that is already true, so it returns at once:

```bash
.claude/skills/verify/baton.sh run <<'EOF'
const task = await taskSpace("notify");
const page = task.page("p1");
await page.goto("https://example.com");
console.log((await task.requestHelp("verify probe", { until: { url: /example/ } })).resumed);
await task.finish({ keep: [] });
EOF
.claude/skills/verify/baton.sh notified 2m
```

`notified` prints usernoted's `Delivering` lines for `com.apple.ScriptEditor2` from the last 2 minutes and exits 1 when there are none. The log does not hold the text. The title and message come from `helpNotification` in `src/notify.js`. `BATON_NOTIFY=off` turns the notification off. In zsh `log` is a builtin, so read the log yourself with `/usr/bin/log`.

## Clean up

Run `.claude/skills/verify/baton.sh clean` before you report. It quits the scratch Chromes with `baton stop`, waits until no process names `.twin-scratch/baton` and the port is free, then deletes `.twin-scratch/baton`. Quitting, not a signal, lets Chrome remove its 1.5 GB code sign clone. When something is still running it lists the pids and exits 1. Keep evidence outside `.twin-scratch/baton`, as the example keeps `.twin-scratch/example.png`.

## Keep this file true

`test/verify-skill.test.js` runs in `npm test`. It fails when a file, env var, command or API method named here is gone, and names the line of this file to fix.

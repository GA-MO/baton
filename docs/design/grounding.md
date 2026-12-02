# Grounding: own-browser

## Goal

The user liked ego-lite (a closed-source Chromium fork by Citro Labs) for one reason above all: it imports the user's Chrome profile, so an agent can use sites the user is already signed into. A network and binary audit showed ego-lite reports to Sentry, has Chromium usage statistics on by default, embeds google-analytics and vendor CDN URLs, and keeps a persistent install UUID. The user wants their own tool with the same agent ergonomics and the same "already signed in" property, without a third party in the data path.

own-browser is that tool. CLI name `ownb`. Package name `own-browser`. It lives in this repository.

## What we keep from ego-lite (the agent-facing contract)

The reference API is ego-browser's skill: `~/.claude/skills/ego-browser/SKILL.md` (read it in full). The parts that made agents productive this session:

- One CLI call runs a whole JavaScript script (heredoc or `-e`) in Node with browser helpers as globals, so an agent does N actions in one tool call.
- Each invocation is a new Node process. Task spaces, tabs and page labels (`p1`, `p2`) persist across invocations; JS variables do not.
- A task space groups the pages one agent owns. Several agents can run at once without touching each other's pages. `finish({ keep })` closes the rest.
- `page.snapshot()` returns an accessibility tree with refs (`@12`) that later actions accept, including in a later invocation until the page changes.
- Element actions take refs, `text=`, role locators, CSS. Actions auto-wait and scroll into view. Clear errors on ambiguous matches (ego-browser reported "matched 3 elements" with candidates, which let the agent fix the selector in one round).
- `waitForSelector`, `waitForFunction`, `waitForURL`, `screenshot({ path })`, `setInputFiles`, file chooser, downloads with `saveAs`, `page.fetch` with the page's cookies, `evaluate`, dialogs, raw CDP escape hatch.
- `handOff()` lets the human act in the visible window (login, OTP) and the agent resume.

We do not need ego-lite's profile picker, Ego cloud features, update notices, or its custom browser.

## What the PoC proved (commit 8d06c1f)

- `import-profile.sh` copies the Chrome profile's `Cookies` SQLite file with `sqlite3 .backup`, deletes every row whose `host_key` is not in an allowlist, and writes it to `~/.agent-browser/user-data/Default/Cookies`. Cookie values stay encrypted. Nothing reads the Keychain.
- `poc-check.mjs` launches `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=~/.agent-browser/user-data --remote-debugging-port=9333 --no-first-run --no-default-browser-check`, attaches over raw CDP, and opened `https://trello.com/b/abc123/storefront-redesign` signed in (7 lists, Create/Share visible, no "Log in").
- Why it works: the same Google Chrome binary decrypts cookies with the same Keychain item ("Chrome Safe Storage"). A different Chromium build would not.
- The agent profile directory now also contains everything Chrome created on first launch (History, Local Storage, Preferences, Device Bound Sessions, and so on). Re-import replaces only `Cookies`.

## Hard constraints

- Chrome 136+ refuses `--remote-debugging-port` on the default user-data-dir. The agent browser must use its own directory. It runs alongside the user's normal Chrome as a separate instance.
- Claude Code's sandbox denies reads of `~/Library/Application Support/Google/Chrome` to the agent, including `!` commands. Import must be a command the human runs in their own Terminal. Everything else (start, run, stop) must work from inside Claude Code's sandbox.
- The import must stay allowlist-only. Never decrypt cookies, never read the Keychain, never import `Login Data` passwords. Refuse to import while the agent browser is running (Chrome holds the SQLite file).
- Local only. No telemetry, no network calls from the tool itself other than to the browser's CDP endpoint on 127.0.0.1.
- macOS, Apple Silicon, Node v22.23 (type stripping is on by default, so `.ts` runs directly with `node`). Dependencies: `playwright-core` only (1.64.x on npm). Do not download Playwright's browsers; drive the installed Google Chrome via `chromium.connectOverCDP`.
- Several agents may run `ownb run` at the same time against the one browser.
- The agent must never disturb the human. The agent browser is a separate Chrome instance from the user's daily Chrome. Agent pages open without stealing macOS focus or raising the window over what the user is typing in (for example `Target.createTarget` with `background: true`, starting Chrome without activating it). Input goes to pages over CDP, never through the OS mouse or keyboard. Each task space owns its own window so concurrent agents and the human's own tabs in that browser never share a tab. Verify focus behavior on this machine.
- Lowest resource footprint is a user requirement. One shared Chrome instance for all agents, no resident daemon unless measurements justify it, no build step, minimal dependencies, and pages closed on `finish`. Claims about footprint (per-invocation startup time, peak RSS of the Node process, disk size of dependencies) must be measured on this machine, not estimated.

## Observed pitfalls to design against

- Clicking by coordinates broke when the layout shifted; semantic targets worked.
- Waiting on a heading text before the tabs rendered caused "element not found"; auto-waiting locators fixed it.
- A modal detail view kept the same URL, so `waitForURL` was the wrong wait.
- Trello's card composer is a contenteditable; typing while it lacked focus sent keystrokes to the board as shortcuts.
- ego-lite screenshots hung when its window was on an external display.
- Claude in Chrome lost track of which tab group was current; stale state about "which page is mine" is the failure to avoid.

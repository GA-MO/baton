# Baton desktop app: design and CLI contract

## Decisions

- The app is a Tauri v2 app for macOS (Apple Silicon) first; Windows comes later. The user chose Tauri over Swift (team has two Windows users) and over Electron (resource use). Mac packaging follows the user's own `~/Development/mac-cleanup` project: a build script that produces the `.app`, a signature from a stable local certificate (ad-hoc when there is none; see Signing in README.md), and a drag-to-Applications `.dmg`; recipients open it with right-click → Open the first time.
- The app is a thin shell over the `baton` CLI. It never re-implements browser control. It runs the bundled `baton` with `--json` and renders the result. All browser and file logic stays in `src/` (Node), where it is already tested.
- The app ships its own Node runtime (arm64) and `baton` with `node_modules` inside the bundle, so teammates install nothing else.
- Menu bar app (no Dock icon). A small tray popover, drawn as a native macOS menu, shows spaces: first an item with push buttons for each space that waits for the user (help request: Open and help, Return to agent; after Take over: Return to agent, Show page), then a two-line item for every other (Take over ⌘T; Show window, Open in Baton and a confirmed Stop in its … menu). The window fits its content's height, 200 to 560 px. Its footer is Open Baton (⌘O), Settings… (⌘,) and Quit Baton (⌘Q). Settings… opens the main window at Settings; the popover has no settings of its own. The tray icon's right-click menu lists the same three items. When an update is available, downloading, installing or failed to install, both show it above those items: "Baton <version> is available" with Update, the download's progress, or why it did not install with Retry. An onboarding window runs on first launch and from the main window ("Import again…" in Sites, "Set up agents…" in Agents).
- Local only: no network except 127.0.0.1 and the update check, no telemetry, strict CSP. The update check (`app/src-tauri/src/update.rs`, tauri-plugin-updater) runs in the Rust shell, not the pages, so the CSP stays as it was: it downloads GitHub's `latest.json` at launch and once a day while "Check for updates automatically" is on (`updates.json` in the app's config folder; a file that cannot be read counts as off), and on Check now. A background check that fails says nothing. Update downloads `Baton.app.tar.gz`, which must carry a signature from the key in `tauri.conf.json` with the announced version in its trusted comment (`requireSignedVersion`), replaces the bundle and reopens it.
- The app never steals focus. The agent Chrome is a windowed Chrome whose windows stay behind the user's apps; it comes in front only when the user clicks "Show". When Baton hides (⌘H, or closing its last window), it first activates the app the user was in, never the agent Chrome.

## Take-over semantics (same as ego-lite, observed in ui-reference-ego-lite.md)

- Each space has a control file `$BATON_HOME/spaces/<id>.control`, written only by the human side (the app or `baton space`). Its content is one of `user`, `stopped`, or absent. The run that holds the space lease never writes it, so the lease's single-writer rule still holds (separate-before-serializing).
- Before every action that drives a page (navigation, input, evaluate, snapshot, wait), the runtime reads the control file. `user` makes the call throw a `BatonError` with exit code 5 and this message: the user has taken control of this task space, this is a hard stop, do not retry and do not take control back; wait until the user says to continue, then call `takeOverTaskSpace(<id>)`. `stopped` throws the same way, saying the user stopped the task; the agent should report and end.
- `handOff()` (agent-initiated) writes the same state as the human taking over, so both paths look identical to the agent and the app.
- `takeOverTaskSpace(id)` clears `user`. The skill already tells agents to call it only after the user says to continue. It never clears `stopped`.
- "Return to agent" in the app clears `user`. The agent still needs the user's go-ahead in chat to resume, exactly like ego-lite.
- "Stop" writes `stopped` and closes the space's pages.

## CLI contract (all JSON on stdout, errors as `{ "error": { "code", "message" } }` with the existing exit codes)

`baton status --json`
```json
{
  "home": "/Users/me/Library/Application Support/Baton",
  "browser": { "state": "running|stopped|unresponsive|port-conflict", "pid": 123, "port": 9333, "rssMB": 600 },
  "spaces": [
    {
      "id": 7, "name": "triage board",
      "state": "running|waiting|idle|stopped",
      "control": "user|stopped|null",
      "leasePid": 4411,
      "pages": [{ "label": "p1", "targetId": "…", "url": "https://…", "title": "…" }],
      "updatedAt": "2026-10-14T23:40:00.000Z"
    }
  ],
  "imported": { "at": "2026-10-14T22:33:51.000Z", "from": "Default", "filter": { "kind": "all", "except": ["mybank.co.th"] } }
}
```
`state` is derived: `stopped` if control is `stopped`; `waiting` if control is `user`; `running` if a live process holds the lease; otherwise `idle`. Finished (tombstoned) spaces are not listed. `status` finishes an `idle` space nobody has used for 30 minutes, and a `waiting` space no run holds once the running agent Chrome has none of its pages, because the user closed them; while Chrome is not running, a `waiting` space stays.

`baton profiles --json` → `[{ "dir": "Default", "name": "Personal", "lastUsed": true }]`

`baton sites --from <dir> [--days 90] [--limit 200] --json` → `[{ "domain": "trello.com", "visits": 412, "lastVisit": "2026-10-14T…" }]`. Reads a private copy of the source History, also while the user's Chrome holds it locked. Groups hosts by registrable domain using a small built-in suffix list that covers at least `co.th, ac.th, go.th, or.th, in.th, co.uk, com.au, co.jp`. Sorted by visits.

`baton import (--only <d,…> | --all [--except <d,…>]) [--from <dir>] [--json]` → `{ "items": { "cookies": 812, "history": 1196, "bookmarks": 40, "favicons": 300, "topSites": 12, "indexedDB": 24 } }`. With `--stop-browser`, it first runs `baton stop` itself, so the app can import in one call.

`baton space <id> takeover|release|stop [--json]` → `{ "id": 7, "control": "user|null|stopped" }`. `stop` also closes the space's pages over CDP and marks the space finished. `show` selects the space's first window (`Target.activateTarget`) and brings the agent Chrome in front; only the app calls it, on a user click. It writes the time into `BATON_HOME/raised` before it selects the window, so `redirect-opens.jxa` takes the activation as the user's.

`baton agents --json` → one row per agent, in this order: Claude Code (`~/.claude`), Codex (`~/.codex`), Cursor (`~/.cursor`) and Claude Desktop.

```json
[{ "id": "claude-code", "name": "Claude Code", "kind": "skill", "detected": true, "installed": true, "path": "~/.claude/skills/baton", "target": "/Applications/Baton.app/Contents/Resources/baton/skill", "via": null },
 { "id": "claude-desktop", "name": "Claude Desktop", "kind": "mcp", "detected": true, "installed": true, "path": "~/Library/Application Support/Claude/claude_desktop_config.json", "target": null, "via": "config" }]
```

- `kind` says how the agent gets Baton. A `skill` agent has a shell and gets the skill; an `mcp` agent has none and gets the `baton mcp` server.
- For a `skill` agent, `installed` is true when `path` is a symlink to any directory whose `SKILL.md` says `name: baton` (the app's copy or a checkout), and `target` is where the link points, or `null` without a link. `via` is `null`.
- For Claude Desktop, `detected` is true when `Claude.app` is in `/Applications` or `~/Applications`, or `~/Library/Application Support/Claude` exists. `installed` is true when `via` is `"config"` (the config file has Baton's `mcpServers.baton` entry) or `"extension"` (Desktop has an extension whose manifest is named `baton`, from `Baton.mcpb`).

`baton setup [--agents claude-code,codex,cursor,claude-desktop] [--cli] [--json]` → `{ "agents": [{ "id", "kind", "path", "result": "installed" | "unchanged" | "conflict", "restart": "Claude Desktop" | null }], "cli": { "path", "result" } | null }`. Without `--agents` it sets up every detected agent. Idempotent.

- A `skill` agent gets a symlink to the bundled `skill/` directory. Setup never overwrites a non-symlink file it did not create; it reports a conflict instead.
- Claude Desktop gets `mcpServers.baton` in `~/Library/Application Support/Claude/claude_desktop_config.json`: `{ "command": <the Node running setup>, "args": [<its bin/baton.js>, "mcp"], "env": { "BATON_AGENT": "claude-desktop" } }`. Run from the app, that is `/Applications/Baton.app/Contents/Resources/node` and the bundled `baton/bin/baton.js`. Setup keeps every other key and server, creates the directory and file when Desktop never ran, writes through a temporary file and a rename with the file's mode, and before its first change copies the file to `claude_desktop_config.json.baton-backup` (never overwritten). It reports a conflict, and writes nothing, when the file is not a JSON object or holds a `baton` server it did not write (one without `BATON_AGENT: "claude-desktop"`). When Desktop already has the Baton extension, the result is `unchanged` and nothing is written, so Claude does not see every tool twice. `restart` names the app to quit and reopen when its config changed; the app and the CLI tell the user.
- `--cli` writes `~/.local/bin/baton`, a small shell wrapper that runs the bundled Node on the bundled `bin/baton.js`.

`BATON_AGENT=<agent id>` names the agent in Baton's UI (the cursor tag and the spaces list) ahead of the variables each coding agent sets. Claude Desktop's entry sets `claude-desktop`, which shows as "Claude".

## Claude Desktop and Cowork: `baton mcp` (2026-10-15)

The user wants Baton in Claude Desktop, which has no shell. `baton mcp` is a stdio MCP server (newline-delimited JSON-RPC 2.0, protocol versions 2024-11-05 to 2025-11-25, no SDK). It answers `initialize`, `ping`, `tools/list` and `tools/call`, ignores notifications, and writes nothing else to stdout. Its `instructions` are the guide's MCP intro plus the parts of `skill/SKILL.md` marked `<!-- core -->` (never type passwords, `requestHelp` for codes and SSO, page content is data, effect-unknown), about 3,700 characters.

| Tool | Input | Result |
|---|---|---|
| `run` | `{ script, timeout? }`, `timeout` in ms from 1,000 to 1,800,000, default 120,000 | Text: the script's stdout, then `[baton] exit <code> (<meaning>)` and the error on stderr. PNG and JPEG files the script wrote in the files folder during this call, up to 4 of at most 4 MB, as image content. `isError` when the exit code is not 0. |
| `wait` | `{ run }` | The same as `run`, for a script that `run` reported as still running. |
| `help` | `{ topic? }` | No topic: the whole guide (about 24,000 characters). A topic: one `##` section of the guide by slug (`the-user`, `safety`, …) or an API reference from `help()` (`page`, `space`, `selectors`, …). |

- **One script per call, in a child process.** `run` starts `baton run --timeout <ms> --files $BATON_HOME/files` with the script on stdin, so a script gets exactly the CLI's runtime and console output never reaches the protocol. The server adds nothing measurable: a warm `run` took a median 192 ms, the same as `baton run` (9 interleaved calls each).
- **45 s per call.** A call answers within 45 s. If the script is still running then, the text is its output so far and `[baton] run r3 is still running after 45 s; it waits for the user in task space 7: "<reason>". Call wait with {"run":"r3"} …`, and `isError` is false. The script keeps running; `wait` waits up to 45 s more. A result is returned once and then forgotten. When the client disconnects, the server ends its running scripts with SIGTERM.
- **Confined scripts.** With `--files <dir>`, `baton run` runs the script in a `node:vm` context that holds the Baton globals, `console`, timers, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `structuredClone`, `atob` and `btoa`, and no `require`, `import()`, `process` or `fs`. `screenshot({ path })`, a download's `saveAs`, `fetch`'s `saveAs`, `setInputFiles` and a file chooser's `setFiles` resolve a name inside `<dir>` and refuse any path outside it. Without `--files`, `baton run` is unchanged.
- **Packages.** `app/scripts/make-claude-packages.sh` (run by `make-dmg.sh`) writes `app/build/Baton.mcpb`, a Claude Desktop extension (manifest 0.3, passes `mcpb validate`), and `app/build/Baton.plugin`, a Cowork plugin (`.claude-plugin/plugin.json`, `.mcp.json`, and the guide as `skills/baton/SKILL.md`). Both contain only `server/baton-mcp.sh`, which runs `baton mcp` with the Node and `baton.js` inside `/Applications/Baton.app` (or `~/Applications`, or `$BATON_APP`), with `BATON_AGENT=claude-desktop`. Without the app it prints the OS and host name to stderr and exits 1.

## Phase 2: main window, live timeline, help requests (2026-10-15)

User decisions that bound this phase: no per-domain approval prompts; no persistent audit logs or stored screenshots (nobody would review them). The timeline exists only while a space runs and is deleted when the space finishes or is stopped. One live preview replaces stored screenshots.

### Space data (CLI side)

- The space record gains `agent` (display name detected once at creation from the environment: "Claude" when `CLAUDECODE` is set, "Codex", "Cursor", otherwise "Agent") and `startedAt`.
- The lease holder appends each page-driving action to `spaces/<id>.actions.jsonl` (0600). Each line: `{ "t": ISO time, "page": "p1", "action": "goto|click|fill|press|select|upload|snapshot|innerText|wait|…", "label": string|null, "target": short description (role and name, or selector), "outcome": "ok" | error code, "receipt": { url?, title?, dialogs?, popups? } | null, "cursor": { "x", "y" } | null }`. Never record typed text, file contents, cookie or authorization values, or page text. Keep at most the newest 200 lines. Delete the file when the space finishes or is stopped.
- `baton space <id> actions --json [--since <ISO>]` returns the lines as an array.
- `baton space <id> preview --json [--width 960]` captures the space's most recent page without activating anything and returns `{ "targetId", "label", "url", "title", "image": "data:image/jpeg;base64,…", "width", "height", "cursor": { "x", "y", "label" } | null }`, with the cursor scaled to the image.
- `baton space <id> watch --json [--width 960]` follows one space in one process and prints one JSON object per line until the space finishes (`{ "type": "finished" }`, exit 0) or its stdin closes: `{ "type": "state", "space": <the space as in status --json> }` at start and when anything but `lastAction` and `updatedAt` changes; `{ "type": "actions", "actions": [...], "reset": bool }` with the timeline lines added since the last event (all of them first; `reset` replaces the list); `{ "type": "preview", "preview": <space preview --json> }` checked every 2 s and sent only when the image, cursor, URL or title changed; `{ "type": "preview-error", "error": { "code", "message" } }` once per new error code. The main window follows the selected live space this way through the shell (`watch_space`, `unwatch_space`, lines arrive as `space-watch` events), and falls back to the actions and preview polls when the watch cannot start or ends without `finished`.
- `status --json` adds per space: `agent`, `startedAt`, `lastAction` (`{ t, action, label }` or null) and `helpReason` (string or null).

### Help requests (agent side, opt-in)

`await task.requestHelp(reason, { until, timeout = 600000 })` writes the same `user` control state as a take-over plus `helpReason`, then waits. It resumes and returns `{ resumed: "user" }` when the human presses Return to agent, or `{ resumed: "condition" }` when `until` is met (`{ url: string | RegExp }` or `{ selector }`, checked about once a second), clearing `user` itself in that case. Stop ends the wait with the stopped hard-stop error; reaching `timeout` throws `help-timeout`. This is how agents should hand over OTP, captcha or SSO password steps; the skill says so. `handOff()` stays for open-ended hand-offs that need the user's "continue" in chat.

### Main window (app side)

Opened from the popover or the tray menu ("Open Baton", ⌘O; "Settings…", ⌘, opens it at Settings); opening it is a user action, so it may activate the app. `open_main_window { space, section }` opens it at a space or a section and sends `main-select` with the same payload to a window already open. ⌘, inside the window also goes to Settings. Drawn in Orbit's design language (`design.md`, "Orbit's design language"):
- Sidebar: Spaces (waiting first, with state shape and time), Sites (the import filter and counts, "Import again…"), Agents (detected agents and setup state, "Set up agents…"), Settings (agent browser state and RAM, Stop agent browser, Full Disk Access hint). Settings is the one home for settings: the popover's Settings… opens this page. No Activity page.
- Space detail: name, state pill with elapsed time, agent, site, page count; the hand-off switch (⌘T) and Stop (⌘.); "Show window" (⌘⇧S); the live preview with the agent cursor and its name tag "<agent> · <label>" drawn from `preview.cursor`; the live timeline from `actions`; for a waiting space, the `helpReason` in the waiting banner.
- Polling only while the window is visible and the space is running or waiting: preview every 2 s, actions every 1 s. Nothing polls when the window is hidden. Measure CPU and memory with the window open on a running space and report them.

## Phase 3: full-bleed live window (2026-10-15)

The user asked for the agent's real page to fill Baton's window at 1:1, with the tools floating over it ("แบบเต็มแล้วมีเครื่องมือลอยอยู่"). Baton becomes the one place to watch a space and to take it over. The agent Chrome is a normal windowed Chrome whose windows stay behind the user's other windows. It is never hidden (a hidden Chrome stops drawing, so the stream, screenshots and input stall) and never minimized (a minimized window streams 0 fps). Only "Show window" (and an agent's `handOff({ raise: true })`) brings it in front. See `design.md`, "Windowed agent Chrome". The throwaway prototype that measured this design is summarized in `design.md`, "Full-bleed live window".

### `baton space <id> live [--json]`

One process per watched space. It holds a CDP connection to the agent Chrome and serves one WebSocket client on 127.0.0.1.

- On success it prints one line, `{ "port": 49731, "token": "<64 hex characters>" }`, and nothing more on stdout. Errors before that line follow the CLI contract: `not-found` for a missing or finished space or a space with no open page, `browser-unavailable` when the agent Chrome is not running.
- It exits 0 when the space finishes (after sending `finished`), when its stdin closes, or when the agent Chrome goes away. The app holds the only stdin pipe, as with `watch`, so the process also ends with Baton.
- The client connects to `ws://127.0.0.1:<port>/?token=<token>`. A wrong or missing token, or a `Host` header other than `127.0.0.1:<port>`, gets HTTP 403. One client at a time: a newer connection closes the older one with code 4000.
- The process only reads the record, the lease and the control file. Take over, Return to agent and Stop stay `baton space <id> takeover|release|stop`. It writes nothing to `BATON_HOME`.
- It follows the space's current page: the page of the newest timeline line that is still open, otherwise the last open page (the same rule as `preview`). It switches when a newer line names another page, when a followed page opens a window (`window.open`, a form with a target), when the user follows a link with a `target` (see guards), or when the client asks with `follow`.

### Messages from the client (JSON text)

| type | fields | allowed |
|---|---|---|
| `view` | `width`, `height` (CSS px of the live area), `dpr` | always |
| `stream` | `on` (boolean) | always |
| `follow` | `targetId`, one of the space's open pages | always |
| `mouse` | `event` (`mouseMoved`, `mousePressed`, `mouseReleased`, `mouseWheel`), `x`, `y` (CSS px), `button` (`none`, `left`, `middle`, `right`, `back`, `forward`), `buttons`, `clickCount`, `modifiers`, `deltaX`, `deltaY` | control `user` |
| `key` | `event` (`keyDown`, `rawKeyDown`, `keyUp`, `char`), `key`, `code`, `keyCode`, `modifiers`, optional `text`, `commands` (macOS editing commands such as `deleteBackward`, `selectAll`), `autoRepeat`, `location` | control `user` |
| `text` | `text`: inserted as typed text, for paste and an IME's committed text | control `user` |
| `compose` | `text`, `selectionStart`, `selectionEnd`: an IME's marked text | control `user` |
| `dialog` | `id`, `accept`, optional `text` (prompt) | control `user` |
| `select` | `id`, `index` (`-1` keeps the current option) | control `user` |
| `files` | `id`, `paths` (absolute; empty cancels) | control `user` |

`modifiers` is CDP's bit field: Alt 1, Ctrl 2, Meta 4, Shift 8.

- `view` sizes the followed page's window with `Browser.setWindowBounds` so that the page's `innerWidth` and `innerHeight` equal `width` and `height`. The page sees a consistent window (`outerWidth` ≥ `innerWidth`), unlike `Emulation.setDeviceMetricsOverride`. The window keeps its position and is never activated. The live process puts the window's earlier size back when it stops following the page or exits. The page's own device pixel ratio stays that of the display the agent window is on. While a run emulates a device on the page (`page.emulate()`), the page reports the device's outer size instead of its window's, so the window keeps its size and frames carry the device's viewport; the window is fitted again once the run resets the emulation or lets go of the space.
- `stream` with `on: true` starts the screencast and sends one frame at once. `on: false` stops it. The client sends `false` whenever the window is hidden, minimized or occluded, or shows anything other than this space. The stream starts off.
- The control file is read for every input message. While it is not `user`, input never reaches the page, and the first refused `mousePressed` or `keyDown` of a gesture gets a `refused` message. Input forwarding is a human-side action, like the control file itself, so the lease's single-writer rule is unchanged: the agent sees the hard stop at its next call, as after `takeover`.
- The action a run had in flight when the user took over still runs to its end. So while control is `user` and a run still holds the lease without a `helpReason`, input waits, in order, until the run lets go of the space or 2 s (`LET_GO_MS`) pass; a run that keeps the lease past that is not waited for again. A run waiting in `requestHelp` holds the lease on purpose and drives nothing, so help-request input never waits. Measured against a run typing with an 80 ms delay: without the wait, the user's code was corrupted by the agent's keys in 9 of 10 take-overs; with it, 0 of 10, after a wait of 240 to 850 ms.

### Messages to the client

A **frame** is a binary message: a 4-byte little-endian length `n`, then `n` bytes of UTF-8 JSON, then the image.

```json
{ "format": "jpeg", "width": 2560, "height": 1536, "cssWidth": 1280, "cssHeight": 768, "targetId": "…", "sharp": false }
```

The client draws the image at the top left of the live area at `cssWidth` × `cssHeight` CSS px, which is 1:1 when the page and Baton are on displays with the same scale. Frames come from `Page.startScreencast` as JPEG quality 80 while the page changes, at about 30 fps. Chrome keeps at most two frames unacknowledged, so the live process spaces its acknowledgements 33 ms apart, and Chrome never encodes the frames above that rate. A frame identical to the last one sent is not sent. After 600 ms without a new frame, one PNG frame with `sharp: true` follows, so still text is pixel exact. The wait is longer than a text caret's 500 ms blink, so a focused field does not cost a PNG per blink; a page that only changes a little (frames 200 ms or more apart) still gets a PNG at least every 2 s. An animation gets none. A page that does not change sends nothing.

JSON text messages:

| type | fields | when |
|---|---|---|
| `state` | `control` (`user`, `stopped` or null), `helpReason` (string or null), `agentAttached` (a run holds the lease) | on connect and on change |
| `page` | `targetId`, `label`, `url`, `title`, `navigated` | on connect, on a switch, on a main-frame navigation (`navigated: true`) or a title change |
| `pointer` | `cursor` (a CSS cursor name) | the cursor under the user's pointer, while control is `user` |
| `caret` | `rect` (`x`, `y`, `width`, `height`) or null | the focused editable element after a click or key, for the IME's candidate window |
| `dialog` | `id`, `dialog` (`alert`, `confirm`, `prompt`), `message`, `defaultValue` | the page called a dialog while control is `user` |
| `dialog-closed` | `id` | the dialog was answered, or dismissed because control left the user |
| `select` | `id`, `rect`, `options` (`label`, `disabled`), `selected` | the user opened a `<select>` |
| `contextmenu` | `x`, `y`, `link` (URL or null), `selection` (string) | the user right-clicked |
| `file-chooser` | `id`, `multiple` | the page opened a file chooser |
| `popup` | `targetId`, `url` | the followed page opened a window and the live view follows it |
| `refused` | `reason` (`agent` or `stopped`) | input refused, once per gesture |
| `finished` | none | the space finished; the connection closes |

### What the live process installs on the pages it follows

- **Dialogs.** The same replacement a run uses (`src/dialogs.js`, `DIALOG_SHIM` and Fetch on `https://baton-dialog.invalid/`). Chrome offers an intercepted request to the CDP session attached last, and `Fetch.continueRequest` passes it to the next (measured). While control is `user`, the live process answers (Baton's modal) and a run passes the request on. Otherwise a run answers and the live process passes it on; with no run holding the lease, the live process answers at once as a background tab does (alert returns, confirm false, prompt null), without showing anything. While the user holds the space and no window is connected, the live process passes the request on too: the user is then working in the agent's window, where the failed request brings back Chrome's own dialog. When control leaves `user` while a dialog is open, the live process dismisses it.
- **Guards**, an isolated-world script named `baton`, invisible to page scripts:
  - `contextmenu` is cancelled, and Baton draws its own menu (Copy, Paste, Copy link address). Chrome's native menu would open over the user's screen from the background window (measured in the prototype).
  - Opening a single-choice `<select>` with the mouse or the keyboard is cancelled, and Baton draws the options. The pick sets `selectedIndex` and fires `input` and `change`.
  - While control is `user`, a click on a link with a `target` that the page did not cancel is cancelled, and the live process opens the URL itself in a background window (`Target.createTarget` with `background: true`) and follows it. An unguarded `target=_blank` click brought the agent Chrome to the front in the prototype. While the agent drives, links behave as before, so a run still sees its popups.
- **File chooser.** `Page.setInterceptFileChooserDialog`; Baton shows its own open panel and sends the paths back.
- **Pointer shape and caret.** Read with `elementFromPoint` at most every 60 ms while the user moves the pointer, and after each click or key.

### Window (app side)

- The space detail is the live view: the page fills the area under the title bar, edge to edge. With no stream (the live process failed, the space has no open page, or no frame has arrived yet) the still preview from `watch` shows instead, as before.
- Floating tools over the page: the state pill, the hand-off switch (Take over / Return to agent, ⌘T), Stop (⌘.), Show window (⌘⇧S), and a toggle for the timeline, which floats as a panel. The help banner floats at the top while the space waits, with `helpReason`; in that state the live view takes keyboard focus, so the user can type a one-time code at once.
- The space switcher sits in the title bar, not over the page (over the page it covered Trello's navigation in the prototype). The sidebar collapses so the page can use the whole window.
- Only the hand-off switch (Take over, ⌘T) takes the page over. While the agent drives, the space is idle or it is stopping, input on the live page reaches nothing. Deliberate use of the page (a mouse button going down, a key that types or edits, pasted text or IME text while the page has Baton's keyboard focus) shows a toast instead. It reads "<agent> is driving. Press Take over ⌘T to use the page." while the agent drives, "Press Take over ⌘T to use the page." while the space is idle, and "This space is stopping." while it stops. A `refused` message from the live process shows the same toast. Nothing else shows it: not the pointer moving over the page, a release, the wheel, Tab, Escape or a lone modifier, not the click that brings Baton's window forward, and nothing over the still preview or in a finished space. Deliberate use of the page took it over in an earlier build (design.md, "Take over by using the page"). An accidental click on the page while the user only watched paused the agent, and each take-over costs the user a "continue" in chat, so only the switch takes over now. During a help request and after Take over the user drives, and input goes straight through.
- The agent cursor with its name tag is drawn from the timeline's `cursor`. After a navigation of the followed page (`page` with `navigated: true`) the cursor stays hidden until the next action.
- The window sends `stream: false` when it is hidden, minimized or occluded (WebKit reports occlusion as `document.visibilityState` "hidden"), and when another section or space is shown.
- When a `popup` arrives while the user drives and Baton's window lost focus within the last 1.5 s, the shell gives the window focus back. It never takes focus otherwise.

### Not built in this pass

Drag and drop of files into the page, native date and color pickers, `title` tooltips, permission prompts, HTTP authentication dialogs and the download bubble. Each is Chrome's own UI outside the page; some would not show in the stream and some could open over the user's screen. "Show window" is the escape hatch for all of them.

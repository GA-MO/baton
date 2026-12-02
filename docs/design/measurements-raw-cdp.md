# Measurements (candidate 2: zero-dependency raw CDP)

Machine: macOS (Darwin 27.0.0), Apple Silicon, Node v22.23.2, Google Chrome 155.0.8059.41.
Chrome: `--user-data-dir=<candidate-2>/chrome-profile --remote-debugging-port=9342`. All scripts are in `proto/`.
Sites: https://httpbin.org/forms/post, https://example.com, https://www.iana.org.

## 1. Refs resolve in a later process

```
node proto/step1-snapshot.mjs https://httpbin.org/forms/post     # process A
node proto/step2-act.mjs 3 "Ada Lovelace" 61                     # process B, new WebSocket
```

Process A printed `textbox "Customer name:" [@3]` and `button "Submit order" [@61]` (ref = backendDOMNodeId).
Process B called `DOM.resolveNode({ backendNodeId })` with no `DOM.enable` / `DOM.getDocument`, filled, clicked.
httpbin echoed `"custname": "Ada Lovelace"`. Result: **yes**, a backendNodeId resolves in a later process.
Timings in B: connect 19.9 ms, resolve+fill 29.7 ms, click-to-load 401 ms (network).

## 2. backendNodeIds are NOT safe as refs on their own

```
node proto/stale-test.mjs
```

Each step on a fresh connection. Probing ids 3, 5, 61 (taken from the first httpbin snapshot):

| state | id range in doc | @3 | @5 | @61 |
|---|---|---|---|---|
| httpbin re-navigated (same renderer) | 121-197 | error "does not belong to the document" | error | error |
| httpbin reload | 198-274 | error | error | error |
| example.com (new renderer) | 1-31 | resolves to `HTML` | error | error |
| iana.org (new renderer) | 1-166 | resolves to a `#text` | error | error |
| httpbin again (new renderer) | 1-78 | resolves to `INPUT name=custtel` (was custname) | resolves to `TEXTAREA name=comments` (was custemail) | error |

Within one renderer process ids are monotonic and old ones fail safely. A cross-site navigation gets a new
renderer and ids restart at 1, so an old ref silently names a different element. The design therefore
keys every ref on (frameId, loaderId) and keeps a monotonic ref counter (dom.ts).

## 3. Per-invocation footprint: connect + attach + viewport snapshot + resolve ref + actionable click

```
for i in $(seq 11); do /usr/bin/time -l node proto/measure.mjs; done
```

Page: httpbin form (85 AX nodes), clicking the "Bacon" checkbox (toggles, no navigation). Second run of 11 reps
after a Chrome restart (first run of 9 reps gave the same numbers: 0.06-0.08 s real, 55.8-56.0 MB RSS).

| rep | connect+attach ms | snapshot ms | click ms | in-script ms | wall s | max RSS bytes | peak footprint bytes |
|---|---|---|---|---|---|---|---|
| 1 | 20.2 | 3.8 | 20.8 | 44.7 | 0.07 | 56000512 | 21908408 |
| 2 | 20.7 | 3.2 | 20.1 | 44.0 | 0.07 | 56016896 | 21924792 |
| 3 | 21.0 | 2.9 | 20.4 | 44.3 | 0.07 | 55836672 | 21695344 |
| 4 | 20.5 | 2.8 | 19.7 | 43.0 | 0.07 | 55885824 | 21744496 |
| 5 | 22.2 | 2.9 | 19.8 | 44.9 | 0.07 | 55803904 | 21711800 |
| 6 | 21.6 | 3.2 | 19.8 | 44.6 | 0.07 | 55951360 | 21810032 |
| 7 | 20.5 | 3.4 | 20.0 | 43.9 | 0.07 | 55918592 | 21826488 |
| 8 | 21.3 | 2.9 | 20.0 | 44.3 | 0.07 | 55869440 | 21711704 |
| 9 | 20.3 | 3.1 | 19.8 | 43.2 | 0.07 | 55934976 | 21810080 |
| 10 | 21.9 | 3.0 | 19.8 | 44.7 | 0.07 | 55853056 | 21728136 |
| 11 | 22.2 | 3.2 | 19.8 | 45.2 | 0.07 | 55918592 | 21810080 |

**Medians: wall 0.07 s, max RSS 55.9 MB (53.3 MiB), in-script 44.3 ms (connect 20.7, snapshot 3.1, click 19.8).**

Baseline `node -e ''` (5 reps): 0.02 s real, 39.8 MB max RSS. So the CDP client + work adds ~16 MB RSS
and ~50 ms over bare Node. What limits each number:
- click ~20 ms is the actionability loop: two in-page checks 16 ms apart for box stability, then three
  `Input.dispatchMouseEvent`. It is a deliberate wait, not CDP latency.
- connect ~20 ms is HTTP `/json/version` + WebSocket open + `Target.attachToTarget`.
- snapshot 3 ms is small because the page is small (85 AX nodes). iana.org (209 AX nodes): 4.4 ms full,
  3.9 ms viewport-filtered. Not measured: a heavy app (Trello, thousands of nodes).
- Dependencies on disk: 0 bytes (no node_modules). Prototype runtime code: 149 lines.

## 4. Type stripping cost (decides .js vs .ts for the shipped runtime)

```
node proto/js-check.mjs   vs   node proto/ts-check.ts    (5 reps each, alternating)
```

| file | wall s | max RSS |
|---|---|---|
| js-check.mjs | 0.02 | 42.1-42.3 MB |
| ts-check.ts | 0.04-0.05 | 65.3-65.5 MB |

Running any `.ts` file costs **+23 MB RSS and +20-30 ms** per process (Node 22's type-stripping loader).
Every `ownb run` would pay it.

## 5. Focus: does the agent browser take the user's foreground?

```
proto/focus-test.sh open-g ; proto/focus-test.sh open-g-nostartup ; proto/focus-test.sh spawn
```

Frontmost process (name:pid) via `osascript ... first process whose frontmost is true`; the user's own Chrome was 10227.

| launch mode | before launch | after launch | after `Target.createTarget({newWindow:true, background:true})` |
|---|---|---|---|
| `open -g -n -a Chrome --args ...` (startup window) | Chrome:10227 | **Chrome:14359 (agent Chrome took focus)** | 14359 |
| `open -g -n -a Chrome --args ... --no-startup-window` | 10227 | 10227 | 10227 |
| direct spawn, `--no-startup-window` | 10227 | 10227 | 10227 |

Launching with a startup window steals focus even with `open -g`. `--no-startup-window` plus background
windows over CDP never changed the frontmost app. `window.open` from a space page via
`Runtime.evaluate(..., { userGesture: true })` put the new tab in the same window (same windowId) without a
focus change (proto/window-download-test.mjs). Clicks and screenshots work on a background window
(screenshot 40 ms, 169 KB base64).

## 6. Dialogs across processes (proto/dialog-test.mjs)

- Attached with `Page.enable`: `alert()` delivered `Page.javascriptDialogOpening` (`hasBrowserHandler: true`).
- `prompt()` scheduled, client disconnected, new client attached 1.2 s later with `Page.enable`: no event,
  `Page.handleJavaScriptDialog` → "No dialog is showing", and `prompt()` had returned `null`. Chrome dismissed
  the unattended dialog. Not tested: a dialog in the foreground window, or `beforeunload`.

## 7. Files and downloads

- `DOM.setFileInputFiles({ files, backendNodeId })` set `upload.txt:13` (name:size) on a file input.
- `Browser.setDownloadBehavior` is browser-wide and owned by the last client that set it
  (proto/window-download-test.mjs, proto/dl2-test.mjs): when that client disconnects, behavior reverts to
  Chrome's default for everyone, and a download from another still-connected client landed in
  `~/Downloads/t4.txt` (and `t2.txt` in the earlier run). Concurrent `ownb run` processes would race.
- Fix measured in proto/dl-pref-test.mjs: write `download.default_directory` into the profile's
  Preferences while Chrome is stopped, then each process uses `{ behavior: "default", eventsEnabled: true }`.
  Downloads landed in our dir before and after another client set and dropped its own behavior;
  `Browser.downloadProgress` carries `filePath`; duplicate names became `p2 (1).txt`.
- Download events reached every connected client that enabled them (two clients both got `downloadWillBegin`).

Side effect to report: the probe left two 3-byte test files (`t2.txt`, `t4.txt`) in `~/Downloads`.
`rm -f` returned 0, but the sandbox blocks listing `~/Downloads`, so removal is unverified.

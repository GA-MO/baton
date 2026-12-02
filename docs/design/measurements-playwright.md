# Measurements (candidate 1, playwright-core direction)

Machine: macOS (Darwin 27.0.0), Apple Silicon, Node v22.23.2, Google Chrome 155.0.8059.41, playwright-core 1.64.1.
All scripts are in `proto/`. Chrome was launched on `--user-data-dir=<candidate-1>/chrome-profile --remote-debugging-port=9341` and killed by that user-data-dir at the end.
Wall time from `/usr/bin/time -l` (10 ms resolution) via `proto/rep.sh N cmd...`, which prints every run and the median. RSS = "maximum resident set size" of the Node process.

## Dependency size

```
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install playwright-core@1.64.1   # "added 1 package in 481ms"
du -sk node_modules            -> 13632 KB (13 MB), one package, zero transitive deps
lib/coreBundle.js 3.4 MB, lib/utilsBundle.js 2.9 MB
```
No browser download: ownb uses /Applications/Google Chrome.app.

## Per-invocation footprint

`bench.mjs` = import playwright-core, connectOverCDP, find our page by targetId (Target.getTargetInfo per page), `ariaSnapshot({ mode: "ai" })` on httpbin.org/forms/post, click `aria-ref=` of radio "Large", disconnect.
`bench-raw.mjs` = baseline without Playwright: raw WebSocket CDP, `Accessibility.getFullAXTree`, `DOM.getBoxModel`, two `Input.dispatchMouseEvent`.

| run (repetitions) | median wall ms | median peak RSS MB | raw walls |
|---|---|---|---|
| `node -e ''` (7) | 20 | 38.0 | 20 x7 |
| `import("playwright-core")` only (7) | 180 | 129.5 | 190 190 200 180 180 180 180 |
| same, NODE_COMPILE_CACHE warm (7) | 150 | 129.3 | 150 x7 |
| bench.mjs, 3 pages open (9) | 270 | 133.7 | 260 270 270 250 270 270 270 270 270 |
| bench.mjs, compile cache, 3 pages (9) | 240 | 133.5 | 210 240 240 240 240 240 270 240 240 |
| bench.mjs, compile cache, 15 pages open (9) | 270 | 138.1 | 280 270 290 270 270 350 280 270 270 |
| bench.mjs, compile cache, windowless launch, 2 pages (9) | 240 | 133.3 | 270 240 240 240 240 240 240 240 240 |
| bench-raw.mjs, raw CDP (9) | 40 | 53.1 | 40 x9 |

In-process phase split (one run, 3 pages): import 172, connect 45, find 8, snapshot 15, click 23, close 3 ms.
With 15 pages: import 121, connect 81, find 17, snapshot 14, click 23 ms. connectOverCDP attaches to every tab: about +3 ms per open page.

Explanation of the number: ~70% of an invocation is loading playwright-core's 6.3 MB of bundles (180 ms, +92 MB RSS over bare Node). Connect + work is ~60-90 ms. The compile cache (`module.enableCompileCache`) saves ~30 ms; cache is 1.1 MB on disk.

Concurrency: 4 `bench.mjs` at once against the one Chrome, 5 rounds. Slowest-of-4 wall per round: 321, 312, 310, 305, 308 ms (median 310); per-process totals 242-287 ms. No errors, no interference.

## Snapshot cost (median of 5, same connection)

| page | ariaSnapshot ai ms | chars |
|---|---|---|
| httpbin.org/forms/post | 4.2 | 1,683 |
| www.iana.org | 5.8 | 6,795 |
| www.iana.org/domains/root/db (17,877 AX nodes) | 165.9 | 461,229 |

This is also the cost of translating a ref from an earlier invocation (one hidden re-snapshot per page per process). Chrome's `Accessibility.getFullAXTree` on the same pages: 2.5 / 5.9 / 228 ms.

## Ref survival across processes (answers the design's riskiest question)

`a.mjs` (process A) took `ariaSnapshot({ mode: "ai" })`; same-process `locator("aria-ref=e5").count()` = 1.
`b.mjs` (process B, reconnect):
```
expando in main world: null                      # Playwright's _ariaRef is not visible to page JS
B count aria-ref=e5 before re-snapshot: 0        # refs do NOT survive reconnect
B count aria-ref=e5 after re-snapshot: 1         # re-snapshot repopulates; unchanged page -> same numbers
value: Ada                                        # fill via aria-ref=e5 worked
```
`c.mjs` (insert elements above the target):
```
same-proc s1: button "Inserted" [ref=e4] | textbox "Customer name:" [ref=e7]
same-proc s2: button "Inserted2" [ref=e48] | button "Inserted" [ref=e4] | textbox "Customer name:" [ref=e7]   # stable within a process
new-proc:     button "Inserted2" [ref=e4]  | button "Inserted" [ref=e6] | textbox "Customer name:" [ref=e9]    # renumbered across processes
```
Source check: the `aria-ref` engine reads `this._lastAriaSnapshotForQuery` of the injected script; `lastRef` restarts per injected-script instance (`coreBundle.js` injected source).

Translation prototype, ordinal-only descriptor (`refs.mjs`): unchanged page e6->e6 correct; row inserted e8->e10 correct; row removed: refused as stale.
Translation prototype, parent-block descriptor (`refs2.mjs`): rows reordered (Gamma moved to top) e8->e4 clicked Gamma's Delete, correct; row text edited e4->e6 clicked Alpha's Delete, correct; e6->e8 correct.

Rejected anchor: Chrome AX tree backendNodeId. `axagree.mjs` compared (role, name) multisets between Chrome's AX tree and Playwright's snapshot: iana.org 32/37 agree, httpbin 14/15 (time input), root/db 4826/4830. Close but not exact, so a mapping through backendNodeId would need a second matcher with its own failure modes.

## Focus (the "never disturb the human" requirement)

Frontmost app read with `osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`. User's app was `ghostty`.

| action | frontmost after |
|---|---|
| `Target.createTarget({ newWindow: true, background: true })` (Chrome already had a window) | ghostty |
| `Target.createTarget({ background: true })` (tab) | ghostty, but tab landed in Chrome's last-active window, not ours |
| `Target.createTarget({ newWindow: true, focus: false })` | ghostty |
| Playwright goto + fill + click + screenshot in a background window | ghostty; `document.hasFocus()` true; screenshot 49 ms, renders correctly |
| `Runtime.evaluate("window.open(...)", userGesture: true)` from our window | tab in our window, **Google Chrome became frontmost** |
| `open -g -n -a "Google Chrome" --args ... about:blank` | **Google Chrome became frontmost** (CDP ready in 608 ms) |
| `open -g -n -a "Google Chrome" --args ... --no-startup-window` | ghostty (CDP ready in 253 ms, 0 pages, 4 processes, 368 MB) |
| then first `Target.createTarget({ newWindow: true, background: true })` | ghostty |
| download (blob link) + `alert()` + page fetch in one script | Google Chrome was frontmost afterwards; frontmost before this script was already Chrome from an earlier test, so this is inconclusive |

Playwright source: `doCreateNewPage()` sends `Target.createTarget({ url: "about:blank", browserContextId })` with no `background`, so `context.newPage()` must not be used. Playwright enables `Emulation.setFocusEmulationEnabled` on every attached page, which is why background windows behave as focused.

## Other checks

- `browser.close()` on a connectOverCDP connection disconnects only; pages persisted between every process above.
- Downloads over connectOverCDP: `waitForEvent("download")` + `saveAs()` worked (`dl.mjs`, file content "hello"). Playwright sets `Browser.setDownloadBehavior` for the default context while connected.
- Dialogs: `page.on("dialog")` received `alert hey`. Without a listener Playwright auto-dismisses (source: `_onDialog`), relevant for the human's tabs.
- `Browser.getBrowserCommandLine` is refused without `--enable-automation`, and no `DevToolsActivePort` file was written for a fixed port, so identity of the running browser comes from the process table (`pgrep -f -- --user-data-dir=<ours>`).
- `node:sqlite` in Node 22.23 has `DatabaseSync` and `backup()` (prints an ExperimentalWarning).
- Chrome total RSS (sum over its processes, overcounts shared memory): 368 MB windowless; 1,759 MB after two windows had loaded pages including the 460 KB iana db page.

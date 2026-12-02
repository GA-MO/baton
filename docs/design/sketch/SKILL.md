---
name: own-browser
description: Use when you need a browser: open and operate websites, fill forms, click, take screenshots, extract data, download files, or use sites the user is already signed into. Drives the user's own local Google Chrome agent profile through `ownb run`. Local only, no telemetry.
---

# own-browser (`ownb`)

`ownb run` executes one JavaScript script in Node with browser helpers as globals.
Do N actions in one call. Every call is a new process: task spaces, pages and
their labels (`p1`, `p2`) persist between calls; JavaScript variables do not.

```bash
ownb run <<'EOF'
const task = await taskSpace("check order status");
const page = task.page("p1");
await page.goto("https://example.com");
console.log({ space: task.spaceId, page: page.label });
console.log(await page.snapshot());
EOF
```

If heredoc input does not work in your sandbox, use `ownb run -e '...'` with
single quotes outside and double quotes inside.

The script runs in Node, not in the page. Put DOM code inside
`page.evaluate()`. Load Node built-ins with `await import("node:fs/promises")`.
This is not Playwright: use only the API below, `page.evaluate()`, or
`page.cdp()`. Do not import Playwright or launch a browser.

The browser starts on first use. It never takes focus from the user: every
page you open is its own background window. You never need `ownb start`.

## Task spaces

- Use one task space per user goal. Create it once by name, print `spaceId`,
  and resume it by id in later calls: `await taskSpace(7)`.
- Other agents may be running at the same time in their own spaces. Never
  touch a space you did not create. If `ownb run` exits with code 4, another
  call is still running in that space: wait for it, do not create a new space.
- A new space starts with `p1`. Reuse it with `goto()`. `task.newPage()` opens
  another background window when you need two pages at once.
- `await task.tabs()` lists every tab in your windows; one without a `label`
  was opened by the user. `await task.adopt(tab.page)` before using it.
  `task.release(label)` gives a page back to the user without closing it.
- When done: `await task.finish({ keep: [] })`, once. Keep a page only when the
  user should see it: `finish({ keep: ["p2"] })`.

## Observe, then act

Take a snapshot before acting on an unfamiliar page. Do several actions in one
call when you can plan them, wait for the final state, and print a fresh
snapshot last so the next call can act on it.

```js
const page = (await taskSpace(7)).page("p1");
await page.fill("@e21", "user@example.com");
await page.click("loc=role:button[name='Sign in']");
await page.waitForSelector("#account-home", { state: "visible" });
console.log(await page.snapshot());
```

`snapshot()` covers the viewport; pass `{ scope: "full_page" }` for the whole
page or `{ scope: "subtree", root: "@e12" }` for one part (an iframe, a dialog).

Selectors (actions need exactly one match):

- `@e21` refs from the latest snapshot of that page. They work in later calls
  while that element and its surroundings are unchanged. If ownb reports a
  stale ref, take a new snapshot; do not guess another ref.
- `text=Save` (case-insensitive substring) or `text="Save"` (exact)
- `loc=role:button[name='Save']`, `[name*='Sav']` for substring
- `loc=href:/settings`, `loc=css:.row`, `xpath=...`, or plain CSS
- `>> nth=0` after a CSS or text selector

Actions wait for the element to be visible, enabled and stable, and scroll it
into view. On "matched 3 elements", read the candidates in the error and make
the selector specific; do not fall back to coordinates.

Wait for what you expect: `waitForURL()` for navigation,
`waitForSelector()` for elements, `waitForFunction()` for app state. A modal
that keeps the URL needs `waitForSelector`, not `waitForURL`.

For rich-text editors, `fill()` focuses the target first. Before typing with
`page.keyboard`, call `page.focus(selector)`.

Page API: `url() title() info() snapshot() screenshot({ path })`
`goto() reload() waitForURL() waitForSelector() waitForLoadState() waitForFunction() waitForTimeout() waitForEvent()`
`click() dblclick() hover() dragAndDrop() fill() selectOption() focus() press() setInputFiles() waitForFileChooser() close()`
`acceptDialog(text?) dismissDialog()` `mouse.*` `keyboard.*` `evaluate(fn, arg) fetch(url, init) cdp(method, params) events()`.
Run `ownb run -e 'console.log(help("page"))'` for signatures.

## Screenshots and coordinates

Use `await page.screenshot({ path: "/abs/path.png" })` for canvas, maps or
visual checks, then view the file. Coordinates are CSS pixels. Snapshots are
cheaper; do not take both by default.

## Popups, dialogs, files

Actions return a receipt. `receipt.popups[0].label` is a new page already in
your space. `receipt.dialog` means a dialog is open: call `acceptDialog()` or
`dismissDialog()` before anything else on that page.

```js
const dl = page.waitForEvent("download", { timeout: 30_000 });
await page.click("text=Export");
await (await dl).saveAs("/abs/path/report.csv"); // before the script ends

await page.setInputFiles("input[type=file]", ["/abs/path/photo.jpg"]);

const r = await page.fetch("/api/items", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
await page.fetch("/logo.png", { saveAs: "/abs/path/logo.png" });
```

## The user

If the user must act (log in, OTP, CAPTCHA, a permission prompt), call
`await task.handOff({ message: "Log in to Trello in the window titled ..." })`,
end the call, and tell the user what to do. After they confirm:
`const task = await takeOverTaskSpace(7)`. Exit code 5 means the space is
under user control: stop and tell the user.

If a site shows you signed out, the user may need to re-import cookies. Ask
them to run, in their own Terminal: `ownb import --only example.com`.
You cannot run the import yourself.

## Escape hatches

`page.cdp(method, params)` for Page/Runtime/DOM/Input/Network commands,
`task.cdp()` for Target/Browser commands. Raw CDP can invalidate refs; take a
new snapshot afterwards.

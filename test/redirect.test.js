// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

/** The pure rules of redirect-opens.jxa, run without the ObjC bridge, which only `run` uses. */
const { classify, pointerOver, tileOver, asksForAgent, isUsersChrome, openedPages } = vm.runInNewContext(
  `${fs.readFileSync(new URL("../src/redirect-opens.jxa", import.meta.url), "utf8")}; ({ classify, pointerOver, tileOver, asksForAgent, isUsersChrome, openedPages })`,
);

const idle = { sinceRaised: Infinity, commandHeld: false, sinceFlags: 30, sinceKey: 30, sinceMouse: 30, pointer: "elsewhere", returnHeld: false };

test("activations the user asked for are left alone", () => {
  assert.equal(classify({ ...idle, sinceRaised: 0.2 }), "asked", "Show window or handOff({ raise: true })");
  assert.equal(classify({ ...idle, commandHeld: true, sinceKey: 0.05 }), "asked", "⌘ still held");
  assert.equal(classify({ ...idle, sinceFlags: 0.03, sinceKey: 0.2 }), "asked", "⌘Tab, which switches as ⌘ is let go");
  assert.equal(classify({ ...idle, sinceMouse: 0.02, pointer: "agent" }), "asked", "a click on an agent window");
  assert.equal(classify({ ...idle, sinceMouse: 0.03, pointer: "mission-control" }), "asked", "a click on an agent window in Mission Control");
  assert.equal(classify({ ...idle, sinceMouse: 0.01, pointer: "agent-tile" }), "asked", "a click on the Chrome tile that stands for the agent Chrome");
  assert.equal(classify({ ...idle, sinceMouse: 0.01, pointer: "own-tile" }), "asked", "a click on the agent Chrome's own tile, Chrome not pinned");
});

test("opens of Chrome from the Dock, Spotlight and Finder are handed on", () => {
  assert.equal(classify({ ...idle, sinceMouse: 0.04 }), "open", "a Dock click or a Finder double-click");
  assert.equal(classify({ ...idle, sinceKey: 0.08, sinceFlags: 2, returnHeld: true }), "open", "Return in Spotlight");
  assert.equal(classify({ ...idle, sinceRaised: 8, sinceMouse: 0.04 }), "open", "a Show window long ago");
});

test("activations with no sign of the user are the agent Chrome's own", () => {
  assert.equal(classify(idle), "self", "no input just before it");
  assert.equal(classify({ ...idle, sinceKey: 0.1, sinceFlags: 4 }), "self", "typing in another app");
  assert.equal(classify({ ...idle, sinceFlags: 1.5, sinceMouse: 1.2, pointer: "agent" }), "self", "old input does not count");
});

/** A window as CGWindowListCopyWindowInfo lists it, numbered by its place in the list it is put in. */
const win = (/** @type {number} */ pid, /** @type {string} */ owner, /** @type {number} */ layer, X = 0, Y = 0, Width = 1470, Height = 956) => ({
  kCGWindowNumber: 0,
  kCGWindowOwnerPID: pid,
  kCGWindowOwnerName: owner,
  kCGWindowLayer: layer,
  kCGWindowAlpha: 1,
  kCGWindowBounds: { X, Y, Width, Height },
});
/** @param {ReturnType<typeof win>[]} windows */
const numbered = (windows) => windows.map((w, i) => ({ ...w, kCGWindowNumber: i + 1 }));

test("the pointer is over Mission Control while its Dock window covers the screen", () => {
  const screens = [{ width: 1470, height: 956 }];
  const agent = 501;
  const [menuBar, zed, agentWindow] = numbered([win(411, "Window Server", 24, 0, 0, 1470, 33), win(63013, "Zed Preview", 0, 0, 33, 1470, 868), win(agent, "Google Chrome", 0, 40, 40, 1280, 800)]);
  const dock = (/** @type {number[]} */ ...bounds) => ({ ...win(27676, "Dock", 20, ...bounds), kCGWindowNumber: 9 });
  const desktop = [menuBar, zed, agentWindow];
  // Measured while the user used Mission Control: one Dock window at layer 20, the size of the screen.
  const missionControl = [menuBar, dock(), zed, agentWindow];
  assert.equal(pointerOver(missionControl, { x: 600, y: 400 }, 9, agent, screens), "mission-control");
  assert.equal(pointerOver(desktop, { x: 600, y: 400 }, zed.kCGWindowNumber, agent, screens), "elsewhere", "an agent window behind the user's app");
  assert.equal(pointerOver([menuBar, agentWindow, zed], { x: 600, y: 400 }, agentWindow.kCGWindowNumber, agent, screens), "agent");
  assert.equal(pointerOver([menuBar, dock(300, 880, 870, 76), zed], { x: 600, y: 900 }, 9, agent, screens), "elsewhere", "the Dock itself");
  assert.equal(pointerOver([menuBar, dock(0, 0, 2560, 1440), zed], { x: 600, y: 400 }, 9, agent, screens), "elsewhere", "a Dock window the size of no screen");
  assert.equal(pointerOver(missionControl, { x: 600, y: 10 }, menuBar.kCGWindowNumber, agent, screens), "elsewhere", "the menu bar");
});

test("the window a click goes to decides, not an overlay that lets clicks through", () => {
  // Measured 2026-10-22 with a stuck screencaptureui, on a 1470x956 main screen and a 3840x2160 one above
  // its right: the overlay covered the main screen at layer 24, alpha 1, above every app.
  const screens = [{ width: 1470, height: 956 }, { width: 3840, height: 2160 }];
  const agent = 23365;
  const agentWindow = win(agent, "Google Chrome", 0, 100, 60, 1200, 860);
  const windows = numbered([
    win(606, "Window Server", 2147483630, 5286, -689, 28, 28),
    win(54450, "Screenshot", 24),
    win(606, "Window Server", 24, 1470, -690, 3840, 30),
    win(606, "Window Server", 24, 0, 0, 1470, 33),
    win(59180, "Baton", 5, 4450, -653, 380, 328),
    win(1683, "Zed Preview", 0, 3125, -567, 1605, 1411),
    agentWindow,
    win(1697, "Finder", -2147483603),
    win(957, "WindowManager", -2147483624),
  ]);
  const [, overlay, , menuBar, , , chrome, desktop] = windows;
  assert.equal(pointerOver(windows, { x: 600, y: 400 }, chrome.kCGWindowNumber, agent, screens), "agent", "a click on the login field");
  assert.equal(pointerOver(windows, { x: 600, y: 10 }, menuBar.kCGWindowNumber, agent, screens), "elsewhere", "the menu bar");
  assert.equal(pointerOver(windows, { x: 600, y: 400 }, overlay.kCGWindowNumber, agent, screens), "elsewhere", "an overlay that takes the click");
  assert.equal(pointerOver(windows, { x: 1400, y: 940 }, desktop.kCGWindowNumber, agent, screens), "elsewhere", "the desktop beside the agent window");
});

test("Mission Control under an overlay is read from WindowManager's shield, not the top window", () => {
  // Measured 2026-10-23 while the user clicked an agent window in Mission Control, on a 1470x956 screen,
  // with a screencaptureui stuck since the day before; the window server hit-tested the click to the shield.
  const screens = [{ width: 1470, height: 956 }];
  const agent = 2614;
  const [menuBar, overlay, dock, shield, spacesBar, highlight, , agentWindow, zed] = numbered([
    win(411, "Window Server", 24, 0, 0, 1470, 33),
    win(62149, "Screenshot", 24),
    win(27676, "Dock", 20),
    win(957, "WindowManager", 19),
    win(957, "WindowManager", 14, 0, 0, 1470, 120),
    win(957, "WindowManager", 2, 100, 160, 600, 400),
    win(957, "WindowManager", 0, 100, 160, 600, 400),
    win(agent, "Google Chrome", 0, 100, 160, 1200, 760),
    win(1683, "Zed Preview", 0, 0, 33, 1470, 868),
  ]);
  const missionControl = [menuBar, overlay, dock, shield, spacesBar, highlight, agentWindow, zed];
  assert.equal(pointerOver(missionControl, { x: 400, y: 300 }, shield.kCGWindowNumber, agent, screens), "mission-control");
  assert.equal(classify({ ...idle, sinceMouse: 0.03, pointer: pointerOver(missionControl, { x: 400, y: 300 }, shield.kCGWindowNumber, agent, screens) }), "asked");
  // Measured 2026-10-23 with the auto-hidden Dock shown: its whole-screen window, and no shield.
  const dockShown = [menuBar, overlay, dock, agentWindow, zed];
  assert.equal(pointerOver(dockShown, { x: 400, y: 300 }, zed.kCGWindowNumber, agent, screens), "elsewhere", "a click past the shown Dock");
  assert.equal(pointerOver(dockShown, { x: 400, y: 300 }, agentWindow.kCGWindowNumber, agent, screens), "agent");
});

test("the user's Chrome is the one started without a profile or debugging port of its own", () => {
  const bin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  assert.equal(isUsersChrome(bin, []), true);
  assert.equal(isUsersChrome(`${bin} --flag-switches-begin --flag-switches-end`, []), true);
  assert.equal(isUsersChrome(`${bin} --user-data-dir=/x/Baton/user-data --remote-debugging-port=9333 --no-startup-window`, []), false);
  assert.equal(isUsersChrome(`${bin} --remote-debugging-pipe`, []), false);
  assert.equal(isUsersChrome(`${bin} --headless --user-data-dir=/tmp/mcp`, []), false);
  const scratch = ["--user-data-dir=/s/users-chrome", "--use-mock-keychain"];
  assert.equal(isUsersChrome(`${bin} --user-data-dir=/s/users-chrome --use-mock-keychain --no-first-run`, scratch), true);
  assert.equal(isUsersChrome(bin, scratch), false, "with test arguments, the user's real Chrome never counts");
});

test("an open moves only the links it brought, never a page the agent had or opened", () => {
  const from = 10_000;
  const seen = new Map([
    ["agent-old", { at: 4_000, url: "https://shop.example/cart" }],
    ["agent-new", { at: 10_400, url: "about:blank" }],
    ["new-tab", { at: 10_200, url: "chrome://newtab/" }],
    ["link", { at: 10_150, url: "https://www.facebook.com/share/p/1" }],
  ]);
  const pages = [
    { id: "agent-old", url: "https://shop.example/cart" },
    { id: "agent-new", url: "https://login.example/" },
    { id: "new-tab", url: "chrome://newtab/" },
    { id: "link", url: "https://www.facebook.com/share/p/1" },
    { id: "unread", url: "https://example.com/" },
  ];
  assert.deepEqual(openedPages(pages, seen, from).map((/** @type {{ id: string }} */ t) => t.id), ["link"]);
});

const CHROME = "/Applications/Google Chrome.app";
/** The Dock's app tiles as measured with both Chromes running: Finder and Chrome pinned, then the separator, VS Code and the second Chrome. */
const dockWith = (/** @type {boolean} */ chromePinned) => [
  { app: "/System/Library/CoreServices/Finder.app", pinned: true },
  ...(chromePinned ? [{ app: CHROME, pinned: true }] : []),
  { app: "/Applications/Visual Studio Code.app", pinned: false },
  { app: CHROME, pinned: false },
  ...(chromePinned ? [] : [{ app: CHROME, pinned: false }]),
];

test("with Chrome pinned, the pinned tile is the user's Chrome and the other is the agent Chrome", () => {
  const dock = dockWith(true);
  assert.equal(tileOver(dock, 1, CHROME), "elsewhere", "the pinned tile: an open, whichever Chrome the Dock bound it to");
  assert.equal(tileOver(dock, 3, CHROME), "agent-tile", "the tile after the separator");
  assert.equal(tileOver(dock, 2, CHROME), "elsewhere", "another app's tile");
  assert.equal(tileOver([{ app: CHROME, pinned: true }], 0, CHROME), "elsewhere", "the only Chrome tile, with only the agent Chrome running");
});

test("with Chrome not pinned, each Chrome tile is its own process's, and a lone one is an open", () => {
  assert.equal(tileOver(dockWith(false), 2, CHROME), "own-tile");
  assert.equal(tileOver(dockWith(false), 3, CHROME), "own-tile");
  assert.equal(tileOver([{ app: CHROME, pinned: false }], 0, CHROME), "elsewhere");
});

test("a click on the agent's tile that the Dock bound to the user's Chrome brings the agent Chrome", () => {
  assert.equal(asksForAgent({ ...idle, sinceMouse: 0.02, pointer: "agent-tile" }), true, "the agent Chrome took the pinned tile by starting first");
  assert.equal(asksForAgent({ ...idle, sinceMouse: 0.02, pointer: "own-tile" }), false, "Chrome not pinned: the user's own tile");
  assert.equal(asksForAgent({ ...idle, sinceMouse: 0.02, pointer: "elsewhere" }), false, "the pinned tile or Finder");
  assert.equal(asksForAgent({ ...idle, sinceMouse: 1.5, pointer: "agent-tile" }), false, "an old click");
  assert.equal(asksForAgent({ ...idle, sinceMouse: 0.3, sinceFlags: 0.05, pointer: "agent-tile" }), false, "⌘Tab after the click");
});

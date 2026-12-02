// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { GUARD_BINDING, GUARD_SCRIPT, guardState, parseGuardEvent, pickOption } from "../src/guards.js";
import { LET_GO_MS, Live, boundsFor, decodeFrame, encodeFrame, imageSize, inputCommand, parseClientMessage } from "../src/live.js";
import { acquireLease, clearUserControl, createSpace, ensureDirs, loadSpace, paths, saveSpace, writeControl } from "../src/store.js";
import { tempDir } from "./tmp.js";

/**
 * A Live over a fake CDP connection, attached to one page (target T1, session S1) and following it,
 * with a fake client socket. `cdpSent` records every CDP call, `toClient` every message sent.
 */
async function fakeLive() {
  const p = paths(tempDir("baton-live-"));
  ensureDirs(p);
  const r = createSpace(p, "live", "Claude");
  saveSpace(p, { ...r, nextLabel: 2, pages: [{ label: "p1", targetId: "T1", origin: "agent" }] });
  /** @type {{ method: string, params: any, sessionId?: string }[]} */
  const cdpSent = [];
  /** @type {((e: any) => void)[]} */
  const listeners = [];
  /** What the page reports to the window-fitting read; a test swaps it to emulate a device. */
  const page = { size: { width: 1280, height: 713, outerWidth: 1280, outerHeight: 800 } };
  const cdp = {
    /** @param {string} method @param {any} params @param {string} [sessionId] */
    send: async (method, params = {}, sessionId) => {
      cdpSent.push({ method, params, sessionId });
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T1", type: "page", url: "https://bo.example/", title: "Back office" }] };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1", url: "https://bo.example/" } } };
      if (method === "Browser.getWindowForTarget") return { windowId: 9, bounds: { width: 1280, height: 800, windowState: "normal" } };
      if (method === "Runtime.evaluate") return { result: { value: page.size } };
      if (method === "Page.captureScreenshot") return { data: Buffer.alloc(24).toString("base64") };
      return {};
    },
    on: (/** @type {(e: any) => void} */ l) => (listeners.push(l), () => {}),
    closed: new Promise(() => {}),
    close() {},
  };
  const live = new Live(p, r.id, /** @type {any} */ (cdp));
  await live.start();
  /** @type {any[]} */
  const toClient = [];
  /** @type {Map<string, (...a: any[]) => void>} */
  const handlers = new Map();
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (/** @type {any} */ m) => toClient.push(typeof m === "string" ? JSON.parse(m) : decodeFrame(m)),
    on: (/** @type {string} */ ev, /** @type {(...a: any[]) => void} */ fn) => handlers.set(ev, fn),
    close() {},
  };
  live.connect(/** @type {any} */ (ws));
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((res) => setImmediate(res));
  };
  /** @param {object} m */
  const fromClient = async (m) => {
    handlers.get("message")?.(Buffer.from(JSON.stringify(m)), false);
    await settle();
    await live.input;
  };
  /** @param {string} method @param {any} params */
  const cdpEvent = async (method, params) => {
    for (const l of listeners) l({ method, params, sessionId: "S1" });
    await settle();
  };
  return { p, id: r.id, live, cdpSent, toClient, fromClient, cdpEvent, page };
}

const press = { type: "mouse", event: "mousePressed", x: 40, y: 50, button: "left", buttons: 1, clickCount: 1 };

test("input reaches the page only while the control file says user, read at every message", async () => {
  const { p, id, cdpSent, toClient, fromClient } = await fakeLive();
  const inputs = () => cdpSent.filter((c) => c.method.startsWith("Input."));
  await fromClient(press);
  await fromClient({ type: "key", event: "keyDown", key: "a", code: "KeyA", keyCode: 65, text: "a" });
  await fromClient({ type: "text", text: "123456" });
  assert.deepEqual(inputs(), [], "nothing reaches the page while the agent drives");
  assert.deepEqual(toClient.filter((m) => m.type === "refused"), [{ type: "refused", reason: "agent" }, { type: "refused", reason: "agent" }], "one note per gesture, none for plain text");

  writeControl(p, id, "user");
  await fromClient(press);
  assert.deepEqual(inputs(), [{ method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 40, y: 50, button: "left", buttons: 1, clickCount: 1, modifiers: 0 }, sessionId: "S1" }]);

  clearUserControl(p, id);
  await fromClient(press);
  assert.equal(inputs().length, 1, "Return to agent blocks input at once, with no cached state");
  writeControl(p, id, "stopped");
  await fromClient(press);
  assert.deepEqual(toClient.at(-1), { type: "refused", reason: "stopped" });
  assert.equal(inputs().length, 1);
});

test("after a take-over, input waits in order for the run that held the space to let go, but never in a help request", async () => {
  const { p, id, cdpSent, fromClient } = await fakeLive();
  const inputs = () => cdpSent.filter((c) => c.method.startsWith("Input.")).map((c) => c.params.type);
  writeControl(p, id, "user");
  const lease = acquireLease(p, id);
  const sent = Promise.all([fromClient(press), fromClient({ type: "key", event: "keyDown", key: "1", code: "Digit1", keyCode: 49, text: "1" })]);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(inputs(), [], "the run's action in flight finishes before the user's input");
  lease.release();
  await sent;
  assert.deepEqual(inputs(), ["mousePressed", "keyDown"], "then everything goes out, in order");

  const helping = acquireLease(p, id);
  const loaded = loadSpace(p, id);
  assert.equal(loaded.state, "live");
  saveSpace(p, { ...loaded.record, helpReason: "Enter the code" });
  const t0 = Date.now();
  await fromClient(press);
  assert.ok(inputs().length === 3 && Date.now() - t0 < 200, "a run waiting for help drives nothing, so input goes through at once");
  helping.release();
});

test("input waits for a run that keeps the lease after a take-over only once, for LET_GO_MS", async () => {
  const { p, id, cdpSent, fromClient } = await fakeLive();
  const inputs = () => cdpSent.filter((c) => c.method.startsWith("Input."));
  writeControl(p, id, "user");
  const lease = acquireLease(p, id);
  const t0 = Date.now();
  await fromClient(press);
  assert.ok(Date.now() - t0 >= LET_GO_MS && inputs().length === 1, "the page is the user's after LET_GO_MS");
  const t1 = Date.now();
  await fromClient(press);
  assert.ok(Date.now() - t1 < 200 && inputs().length === 2, "the same run is not waited for again");
  lease.release();
});

test("dialogs go to Baton while the user holds the space, to the run while it holds the lease, and are answered as a background tab otherwise", async () => {
  const { p, id, live, cdpSent, toClient, fromClient, cdpEvent } = await fakeLive();
  const fetchCalls = () => cdpSent.filter((c) => c.method.startsWith("Fetch.") && c.method !== "Fetch.enable");
  const body = (/** @type {any} */ c) => JSON.parse(Buffer.from(c.params.body, "base64").toString());
  const ask = (/** @type {string} */ requestId) => cdpEvent("Fetch.requestPaused", { requestId, request: { url: "https://baton-dialog.invalid/", postData: JSON.stringify({ type: "confirm", message: "Delete?" }) } });

  await ask("R1");
  assert.equal(fetchCalls().at(-1)?.method, "Fetch.fulfillRequest");
  assert.deepEqual(body(fetchCalls().at(-1)), { accept: false });
  assert.equal(toClient.filter((m) => m.type === "dialog").length, 0, "nothing is shown while nobody drives");

  const lease = acquireLease(p, id);
  await ask("R2");
  assert.deepEqual(fetchCalls().at(-1), { method: "Fetch.continueRequest", params: { requestId: "R2" }, sessionId: "S1" }, "the run's dialog is passed on to the run");
  lease.release();

  writeControl(p, id, "user");
  await live.tick();
  await ask("R3");
  const shown = toClient.find((m) => m.type === "dialog");
  assert.deepEqual({ ...shown, id: undefined }, { type: "dialog", id: undefined, dialog: "confirm", message: "Delete?", defaultValue: "" });
  const before = fetchCalls().length;
  await fromClient({ type: "dialog", id: shown.id, accept: true });
  assert.equal(fetchCalls().length, before + 1);
  assert.deepEqual(body(fetchCalls().at(-1)), { accept: true });
  assert.deepEqual(toClient.at(-1), { type: "dialog-closed", id: shown.id });

  await ask("R4");
  const open = toClient.filter((m) => m.type === "dialog").at(-1);
  clearUserControl(p, id);
  await live.tick();
  assert.deepEqual(body(fetchCalls().at(-1)), { accept: false }, "a dialog left open when the user returns the space is dismissed, so the page is not left blocked");
  assert.ok(toClient.some((m) => m.type === "dialog-closed" && m.id === open.id));
  await fromClient({ type: "dialog", id: open.id, accept: true });
  assert.deepEqual(body(fetchCalls().at(-1)), { accept: false }, "a late answer from Baton does nothing");
});

test("Leave site on a page the user holds shows in Baton, is answered there, and is dismissed with Stay when the space goes back", async () => {
  const { p, id, live, cdpSent, toClient, fromClient, cdpEvent } = await fakeLive();
  const handled = () => cdpSent.filter((c) => c.method === "Page.handleJavaScriptDialog");
  const leave = () => cdpEvent("Page.javascriptDialogOpening", { type: "beforeunload", message: "" });

  await leave();
  assert.equal(toClient.filter((m) => m.type === "dialog").length, 0, "while the agent holds the space, Baton shows nothing");

  writeControl(p, id, "user");
  await live.tick();
  await cdpEvent("Page.javascriptDialogOpening", { type: "alert", message: "hi" });
  assert.equal(toClient.filter((m) => m.type === "dialog").length, 0, "Chrome's own alert is the dialog shim's fallback, not shown twice");
  await leave();
  const shown = toClient.filter((m) => m.type === "dialog").at(-1);
  assert.deepEqual({ ...shown, id: undefined }, { type: "dialog", id: undefined, dialog: "confirm", message: "Leave site? Changes you made may not be saved.", defaultValue: "" });
  await fromClient({ type: "dialog", id: shown.id, accept: true });
  assert.deepEqual(handled().at(-1), { method: "Page.handleJavaScriptDialog", params: { accept: true }, sessionId: "S1" }, "OK leaves");
  assert.deepEqual(toClient.at(-1), { type: "dialog-closed", id: shown.id });

  await leave();
  const inChrome = toClient.filter((m) => m.type === "dialog").at(-1);
  await cdpEvent("Page.javascriptDialogClosed", { result: false, userInput: "" });
  assert.deepEqual(toClient.at(-1), { type: "dialog-closed", id: inChrome.id }, "answered in the agent's window, it closes in Baton");

  await leave();
  const open = toClient.filter((m) => m.type === "dialog").at(-1);
  const before = handled().length;
  clearUserControl(p, id);
  await live.tick();
  assert.deepEqual(handled().slice(before), [{ method: "Page.handleJavaScriptDialog", params: { accept: false }, sessionId: "S1" }], "given back, the page stays and keeps the user's input");
  assert.ok(toClient.some((m) => m.type === "dialog-closed" && m.id === open.id));
  await fromClient({ type: "dialog", id: open.id, accept: true });
  assert.equal(handled().length, before + 1, "a late answer from Baton does nothing");
});

test("a page a run emulates keeps its window size, and is fitted once the run lets go of the space", async () => {
  const { p, id, live, cdpSent, fromClient, page } = await fakeLive();
  const bounds = () => cdpSent.filter((c) => c.method === "Browser.setWindowBounds").map((c) => c.params.bounds);
  const lease = acquireLease(p, id);
  await live.tick();
  page.size = { width: 393, height: 852, outerWidth: 393, outerHeight: 852 };
  await fromClient({ type: "view", width: 1200, height: 700, dpr: 2 });
  assert.deepEqual(bounds(), [], "an iPhone's 393 px would have grown the window to 2087 px");
  page.size = { width: 1280, height: 713, outerWidth: 1280, outerHeight: 800 };
  lease.release();
  await live.tick();
  assert.deepEqual(bounds(), [{ width: 1200, height: 787 }]);
});

test("the stream runs only while the window asks for it, and frames are paced to 30 fps", async (t) => {
  const { cdpSent, toClient, fromClient, cdpEvent } = await fakeLive();
  const sent = (/** @type {string} */ m) => cdpSent.filter((c) => c.method === m).length;
  await fromClient({ type: "view", width: 1200, height: 700, dpr: 2 });
  assert.deepEqual(cdpSent.find((c) => c.method === "Browser.setWindowBounds")?.params, { windowId: 9, bounds: { width: 1200, height: 787 } }, "the window grows by Chrome's own frame around the view");
  assert.equal(sent("Page.startScreencast"), 0, "no stream before the window says it is visible");

  await fromClient({ type: "stream", on: true });
  assert.equal(sent("Page.startScreencast"), 1);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x05, 0xa0, 0x0a, 0x00, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const frame = (/** @type {number} */ n) => cdpEvent("Page.screencastFrame", { data: n === 3 ? Buffer.concat([jpeg, Buffer.from([n])]).toString("base64") : jpeg.toString("base64"), sessionId: n, metadata: { deviceWidth: 1280, deviceHeight: 720 } });
  t.mock.timers.tick(1000);
  await frame(1);
  await frame(2);
  await frame(3);
  const acks = () => cdpSent.filter((c) => c.method === "Page.screencastFrameAck").map((c) => c.params.sessionId);
  assert.deepEqual(acks(), [1], "frames that come faster are acknowledged 33 ms apart, which holds Chrome at 30 fps");
  t.mock.timers.tick(33);
  assert.deepEqual(acks(), [1, 2]);
  t.mock.timers.tick(33);
  assert.deepEqual(acks(), [1, 2, 3]);
  assert.equal(toClient.filter((m) => m.meta).length, 2, "frame 2, identical to frame 1, is not sent again");
  const frames = toClient.filter((m) => m.meta);
  assert.deepEqual(frames[0].meta, { format: "jpeg", width: 2560, height: 1440, cssWidth: 1280, cssHeight: 720, targetId: "T1", sharp: false });

  await fromClient({ type: "stream", on: false });
  assert.equal(sent("Page.stopScreencast"), 1);
  t.mock.timers.tick(1000);
  await frame(3);
  assert.equal(toClient.filter((m) => m.meta).length, frames.length, "a frame that arrives after the stream stopped is not sent");
  assert.equal(sent("Page.captureScreenshot"), 0, "no sharp frame is taken once hidden");
});

test("client messages are parsed at the boundary", () => {
  assert.equal(parseClientMessage("not json"), null);
  assert.equal(parseClientMessage(JSON.stringify({ type: "eval", expression: "1" })), null, "there is no way to run script in the page");
  assert.equal(parseClientMessage(JSON.stringify({ type: "view", width: 2, height: 2 })), null);
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: "mouse", event: "mousePressed", x: 1, y: 2, button: "evil", modifiers: 255 })), {
    type: "mouse", event: "mousePressed", x: 1, y: 2, button: "none", buttons: 0, clickCount: 0, modifiers: 15, deltaX: 0, deltaY: 0,
  });
  const key = parseClientMessage(JSON.stringify({ type: "key", event: "rawKeyDown", key: "Backspace", code: "Backspace", keyCode: 8, commands: ["deleteBackward", "x;y", 3] }));
  assert.deepEqual(key && "commands" in key && key.commands, ["deleteBackward"]);
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: "files", id: "f", paths: ["/tmp/a.pdf", "relative.pdf", 1] })), { type: "files", id: "f", paths: ["/tmp/a.pdf"] });
});

test("input messages map to CDP's input calls, Thai text and macOS editing commands included", () => {
  const key = /** @type {any} */ (parseClientMessage(JSON.stringify({ type: "key", event: "keyDown", key: "ส", code: "KeyL", keyCode: 76, text: "ส" })));
  assert.deepEqual(inputCommand(key), {
    method: "Input.dispatchKeyEvent",
    params: { type: "keyDown", key: "ส", code: "KeyL", windowsVirtualKeyCode: 76, nativeVirtualKeyCode: 76, modifiers: 0, autoRepeat: false, location: 0, text: "ส", unmodifiedText: "ส" },
  });
  const selectAll = /** @type {any} */ (parseClientMessage(JSON.stringify({ type: "key", event: "rawKeyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] })));
  assert.deepEqual(/** @type {any} */ (inputCommand(selectAll)).params.commands, ["selectAll"]);
  assert.deepEqual(inputCommand({ type: "text", text: "สมชาย" }), { method: "Input.insertText", params: { text: "สมชาย" } });
  assert.deepEqual(inputCommand({ type: "compose", text: "ภา", selectionStart: 2, selectionEnd: 2 }), { method: "Input.imeSetComposition", params: { text: "ภา", selectionStart: 2, selectionEnd: 2 } });
  const wheel = /** @type {any} */ (parseClientMessage(JSON.stringify({ type: "mouse", event: "mouseWheel", x: 5, y: 6, deltaY: 120 })));
  assert.deepEqual(/** @type {any} */ (inputCommand(wheel)).params, { type: "mouseWheel", x: 5, y: 6, button: "none", buttons: 0, clickCount: 0, modifiers: 0, deltaX: 0, deltaY: 120 });
});

test("frames carry their meta before the image, and image sizes come from the image", () => {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(2560, 16);
  png.writeUInt32BE(1536, 20);
  assert.deepEqual(imageSize(png, "png"), { width: 2560, height: 1536 });
  const meta = /** @type {const} */ ({ format: "png", width: 2560, height: 1536, cssWidth: 1280, cssHeight: 768, targetId: "T1", sharp: true });
  const out = decodeFrame(encodeFrame(meta, png));
  assert.deepEqual(out.meta, meta);
  assert.ok(out.image.equals(png));
  const window = { width: 1280, height: 800 };
  assert.deepEqual(boundsFor({ width: 1000, height: 600 }, window, { width: 1280, height: 713, outerWidth: 1280, outerHeight: 800 }), { width: 1000, height: 687 });
  // An emulated iPhone reports its own outer size; the window must keep its size instead of growing by 887 px.
  assert.equal(boundsFor({ width: 1000, height: 600 }, window, { width: 393, height: 852, outerWidth: 393, outerHeight: 852 }), null);
});

/**
 * GUARD_SCRIPT in a VM with just enough DOM: listeners by type, elements with `closest`, and the binding.
 */
function guardPage() {
  /** @type {Map<string, ((e: any) => void)[]>} */
  const listeners = new Map();
  /** @type {any[]} */
  const emitted = [];
  const g = /** @type {any} */ ({
    addEventListener: (/** @type {string} */ type, /** @type {(e: any) => void} */ fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    getSelection: () => "picked text",
    [GUARD_BINDING]: (/** @type {string} */ s) => emitted.push(JSON.parse(s)),
    Event: class {
      /** @param {string} type */
      constructor(type) {
        this.type = type;
      }
    },
  });
  g.window = g;
  g.top = g;
  g.globalThis = g;
  vm.createContext(g);
  vm.runInContext(GUARD_SCRIPT, g);
  /** @param {string} type @param {any} init */
  const fire = (type, init) => {
    const e = { defaultPrevented: false, button: 0, preventDefault() { this.defaultPrevented = true; }, ...init };
    for (const fn of listeners.get(type) ?? []) fn(e);
    return e;
  };
  return { g, emitted, fire };
}

const element = (/** @type {Record<string, any>} */ props, /** @type {Record<string, any>} */ ancestors = {}) => ({ ...props, closest: (/** @type {string} */ sel) => ancestors[sel] ?? null });

test("the guards replace Chrome's context menu and select popup, and take over links with a target only while the user drives", () => {
  const { g, emitted, fire } = guardPage();
  const link = { href: "https://bo.example/report", target: "_blank" };
  const menu = fire("contextmenu", { target: element({}, { "a[href]": link }), clientX: 10, clientY: 20 });
  assert.ok(menu.defaultPrevented, "Chrome's native menu would open over the user's screen");
  assert.deepEqual(emitted.at(-1), { kind: "contextmenu", x: 10, y: 20, link: "https://bo.example/report", selection: "picked text" });

  /** @type {string[]} */
  const fired = [];
  const select = {
    tagName: "SELECT", multiple: false, size: 0, disabled: false, selectedIndex: 0,
    options: [{ label: "Bangkok HQ" }, { label: "Phuket" }, { label: "Closed", disabled: true }],
    getBoundingClientRect: () => ({ x: 5, y: 6, width: 200, height: 30 }),
    focus() {},
    dispatchEvent: (/** @type {any} */ e) => fired.push(e.type),
  };
  const down = fire("mousedown", { target: element({}, { select }) });
  assert.ok(down.defaultPrevented);
  assert.deepEqual(emitted.at(-1), { kind: "select", rect: { x: 5, y: 6, width: 200, height: 30 }, options: [{ label: "Bangkok HQ", disabled: false }, { label: "Phuket", disabled: false }, { label: "Closed", disabled: true }], selected: 0 });
  assert.equal(vm.runInContext(pickOption(1), g), true);
  assert.equal(select.selectedIndex, 1);
  assert.deepEqual(fired, ["input", "change"]);
  fire("mousedown", { target: element({}, { select }) });
  assert.equal(vm.runInContext(pickOption(2), g), false, "a disabled option cannot be picked");

  const anchor = element({}, { "a[href][target]": link });
  assert.equal(fire("click", { target: anchor }).defaultPrevented, false, "while the agent drives, its click opens the popup its run expects");
  vm.runInContext(guardState({ on: true, user: true }), g);
  assert.equal(fire("click", { target: anchor }).defaultPrevented, true);
  assert.deepEqual(emitted.at(-1), { kind: "open", url: "https://bo.example/report" });
  assert.equal(fire("click", { target: element({}, { "a[href][target]": { href: "https://x.example/", target: "_self" } }) }).defaultPrevented, false);

  vm.runInContext(guardState({ on: false, user: false }), g);
  assert.equal(fire("contextmenu", { target: element({}) }).defaultPrevented, false, "once the live view is gone the page behaves as Chrome's own again");
});

test("guard reports from the page are parsed and anything malformed is dropped", () => {
  assert.equal(parseGuardEvent("{"), null);
  assert.equal(parseGuardEvent(JSON.stringify({ kind: "open", url: "javascript:alert(1)" })), null);
  assert.deepEqual(parseGuardEvent(JSON.stringify({ kind: "select", rect: {}, options: [{ label: 3 }], selected: "x" })), { kind: "select", rect: { x: 0, y: 0, width: 0, height: 0 }, options: [{ label: "3", disabled: false }], selected: -1 });
});

test("a sharp frame follows once the page is still, or every 2 s while it only blinks, and never during an animation", async (t) => {
  const { cdpSent, fromClient, cdpEvent } = await fakeLive();
  await fromClient({ type: "view", width: 1200, height: 700, dpr: 2 });
  await fromClient({ type: "stream", on: true });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.timers.tick(10_000);
  const sharp = () => cdpSent.filter((c) => c.method === "Page.captureScreenshot").length;
  let n = 0;
  const frame = async () => {
    n++;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x05, 0xa0, 0x0a, 0x00, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, n & 255, n >> 8]);
    await cdpEvent("Page.screencastFrame", { data: jpeg.toString("base64"), sessionId: n, metadata: { deviceWidth: 1200, deviceHeight: 700 } });
  };
  for (let i = 0; i < 90; i++) {
    await frame();
    t.mock.timers.tick(33);
  }
  assert.equal(sharp(), 0, "3 s of animation, no sharp frame");
  t.mock.timers.tick(600);
  assert.equal(sharp(), 1, "600 ms after the last change");
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(500);
    await frame();
  }
  t.mock.timers.tick(100);
  const blinking = sharp() - 1;
  assert.ok(blinking >= 2 && blinking <= 3, `a caret blinking for 5 s gets one about every 2 s, got ${blinking}`);
});

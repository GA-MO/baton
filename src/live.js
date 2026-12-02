// @ts-check
// `baton space <id> live`: the agent's page in Baton's window, and the user's hands on it. One process
// per watched space. It serves one WebSocket client on 127.0.0.1, streams the followed page with
// CDP's screencast, and forwards input only while the control file says `user`. It reads the record,
// the lease and the control file, and writes nothing to BATON_HOME. The protocol is in
// docs/design/app-contract.md, "Phase 3: full-bleed live window".

import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";
import { readActions } from "./actions.js";
import { BrowserUnavailableError, WINDOW, browserState, redirectOpens } from "./browser.js";
import { connectCdp } from "./cdp.js";
import { DIALOG_ATTACH, DIALOG_DETACH, DIALOG_SHIM, DIALOG_URL, dialogFulfill, parseDialogRequest } from "./dialogs.js";
import { BatonError } from "./errors.js";
import { CARET, GUARD_BINDING, GUARD_SCRIPT, GUARD_WORLD, cursorAt, guardState, parseGuardEvent, pickOption } from "./guards.js";
import { currentPage, jpegSize } from "./space.js";
import { leaseHolder, loadSpace, readControl } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./store.js").Control} Control */
/** @typedef {import("./cdp.js").Cdp} Cdp */
/** @typedef {import("./cdp.js").CdpEvent} CdpEvent */
/** @typedef {import("ws").WebSocket} Socket */

/** One frame every 33 ms at most: 30 fps. */
export const FRAME_MS = 33;
/**
 * How long the page must stay unchanged before a sharp (PNG) frame follows the JPEG ones. Longer than a
 * text caret's 500 ms blink: at 300 ms a focused field drew a PNG on every blink, and the agent Chrome
 * spent 26% of a core encoding them (measured).
 */
export const SETTLE_MS = 600;
/** Frames further apart than this are small changes, not an animation. */
const SLOW_FRAME_MS = 200;
/** The longest a slowly changing page goes without a sharp frame, and how soon an overdue one is taken. */
const SHARP_EVERY_MS = 2000;
const OVERDUE_MS = 100;
/** How often the record, the lease and the control file are read. */
const TICK_MS = 1000;
/**
 * How long the user's first input after a take-over waits for the run that held the space to let go of
 * it. The run's action in flight when the control file changed still runs to its end: an agent typing
 * with a delay kept typing into the field the user had just clicked (9 of 10 trials, measured). A run
 * that keeps the lease longer, such as a script that catches the hard stop, gets no more wait than this.
 */
export const LET_GO_MS = 2000;
/** The pointer's shape is read from the page at most this often. */
const POINTER_MS = 60;
/** A client that has not taken this many bytes of frames yet gets no new JPEG frame. */
const BACKLOG_BYTES = 8 << 20;

// ---------- client messages (the boundary: everything from the socket is parsed here) ----------

/**
 * @typedef {{ type: "view", width: number, height: number, dpr: number }
 *   | { type: "stream", on: boolean }
 *   | { type: "follow", targetId: string }
 *   | { type: "mouse", event: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel", x: number, y: number, button: string, buttons: number, clickCount: number, modifiers: number, deltaX: number, deltaY: number }
 *   | { type: "key", event: "keyDown" | "rawKeyDown" | "keyUp" | "char", key: string, code: string, keyCode: number, modifiers: number, text?: string, commands?: string[], autoRepeat: boolean, location: number }
 *   | { type: "text", text: string }
 *   | { type: "compose", text: string, selectionStart: number, selectionEnd: number }
 *   | { type: "dialog", id: string, accept: boolean, text?: string }
 *   | { type: "select", id: string, index: number }
 *   | { type: "files", id: string, paths: string[] }} ClientMessage
 */

const MOUSE_EVENTS = ["mouseMoved", "mousePressed", "mouseReleased", "mouseWheel"];
const KEY_EVENTS = ["keyDown", "rawKeyDown", "keyUp", "char"];
const BUTTONS = ["none", "left", "middle", "right", "back", "forward"];
/** Messages that act on the page as the user; the rest only change what is watched. */
const INPUT_TYPES = new Set(["mouse", "key", "text", "compose", "dialog", "select", "files"]);

/** @param {string} raw @returns {ClientMessage | null} */
export function parseClientMessage(raw) {
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const num = (/** @type {unknown} */ v, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const int = (/** @type {unknown} */ v, d = 0) => Math.trunc(num(v, d));
  const str = (/** @type {unknown} */ v, max = 1_000_000) => (typeof v === "string" ? v.slice(0, max) : "");
  switch (m.type) {
    case "view": {
      const width = int(m.width), height = int(m.height);
      if (width < 16 || height < 16 || width > 10_000 || height > 10_000) return null;
      return { type: "view", width, height, dpr: num(m.dpr, 1) };
    }
    case "stream":
      return { type: "stream", on: m.on === true };
    case "follow":
      return typeof m.targetId === "string" ? { type: "follow", targetId: m.targetId } : null;
    case "mouse":
      if (!MOUSE_EVENTS.includes(m.event)) return null;
      return {
        type: "mouse",
        event: m.event,
        x: num(m.x),
        y: num(m.y),
        button: BUTTONS.includes(m.button) ? m.button : "none",
        buttons: int(m.buttons),
        clickCount: int(m.clickCount),
        modifiers: int(m.modifiers) & 15,
        deltaX: num(m.deltaX),
        deltaY: num(m.deltaY),
      };
    case "key": {
      if (!KEY_EVENTS.includes(m.event)) return null;
      /** @type {ClientMessage} */
      const key = { type: "key", event: m.event, key: str(m.key, 64), code: str(m.code, 64), keyCode: int(m.keyCode), modifiers: int(m.modifiers) & 15, autoRepeat: m.autoRepeat === true, location: int(m.location) };
      if (typeof m.text === "string") key.text = str(m.text, 16);
      if (Array.isArray(m.commands)) key.commands = m.commands.filter((/** @type {unknown} */ c) => typeof c === "string" && /^[A-Za-z]{1,64}$/.test(c)).slice(0, 4);
      return key;
    }
    case "text":
      return typeof m.text === "string" ? { type: "text", text: str(m.text) } : null;
    case "compose":
      return typeof m.text === "string" ? { type: "compose", text: str(m.text, 4096), selectionStart: int(m.selectionStart), selectionEnd: int(m.selectionEnd) } : null;
    case "dialog":
      return typeof m.id === "string" ? { type: "dialog", id: m.id, accept: m.accept === true, ...(typeof m.text === "string" ? { text: str(m.text) } : {}) } : null;
    case "select":
      return typeof m.id === "string" ? { type: "select", id: m.id, index: int(m.index, -1) } : null;
    case "files":
      return typeof m.id === "string" && Array.isArray(m.paths) ? { type: "files", id: m.id, paths: m.paths.filter((/** @type {unknown} */ x) => typeof x === "string" && x.startsWith("/")) } : null;
    default:
      return null;
  }
}

/**
 * Whether the user's input may reach the page. Only the human side writes `user`, and the agent stops at
 * its next call when it sees it, so forwarding input under `user` keeps one driver at a time.
 * @param {Control} control @returns {{ ok: true } | { ok: false, reason: "agent" | "stopped" }}
 */
export function inputGate(control) {
  if (control === "user") return { ok: true };
  return { ok: false, reason: control === "stopped" ? "stopped" : "agent" };
}

/** @param {ClientMessage} m */
export const isInput = (m) => INPUT_TYPES.has(m.type);

/** The first event of a gesture, which gets a `refused` reply when input is blocked. @param {ClientMessage} m */
export const startsGesture = (m) => (m.type === "mouse" && m.event === "mousePressed") || (m.type === "key" && (m.event === "keyDown" || m.event === "rawKeyDown"));

/**
 * The CDP call that delivers a mouse, key, text or compose message to the page.
 * @param {ClientMessage} m @returns {{ method: string, params: object } | null}
 */
export function inputCommand(m) {
  switch (m.type) {
    case "mouse": {
      /** @type {Record<string, unknown>} */
      const params = { type: m.event, x: m.x, y: m.y, button: m.button, buttons: m.buttons, clickCount: m.clickCount, modifiers: m.modifiers };
      if (m.event === "mouseWheel") Object.assign(params, { deltaX: m.deltaX, deltaY: m.deltaY });
      return { method: "Input.dispatchMouseEvent", params };
    }
    case "key": {
      /** @type {Record<string, unknown>} */
      const params = { type: m.event, key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, nativeVirtualKeyCode: m.keyCode, modifiers: m.modifiers, autoRepeat: m.autoRepeat, location: m.location };
      if (m.text !== undefined) Object.assign(params, { text: m.text, unmodifiedText: m.text });
      if (m.commands?.length) params.commands = m.commands;
      return { method: "Input.dispatchKeyEvent", params };
    }
    case "text":
      return { method: "Input.insertText", params: { text: m.text } };
    case "compose":
      return { method: "Input.imeSetComposition", params: { text: m.text, selectionStart: m.selectionStart, selectionEnd: m.selectionEnd } };
    default:
      return null;
  }
}

// ---------- frames ----------

/**
 * @typedef {{ format: "jpeg" | "png", width: number, height: number, cssWidth: number, cssHeight: number, targetId: string, sharp: boolean }} FrameMeta
 */

/** A frame message: 4-byte little-endian length, the JSON meta, the image. @param {FrameMeta} meta @param {Buffer} image */
export function encodeFrame(meta, image) {
  const json = Buffer.from(JSON.stringify(meta));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length);
  return Buffer.concat([head, json, image]);
}

/** @param {Buffer} frame @returns {{ meta: FrameMeta, image: Buffer }} */
export function decodeFrame(frame) {
  const n = frame.readUInt32LE(0);
  return { meta: JSON.parse(frame.subarray(4, 4 + n).toString("utf8")), image: frame.subarray(4 + n) };
}

/** Pixel size of a PNG from its IHDR chunk, or of a JPEG. @param {Buffer} image @param {"jpeg" | "png"} format */
export function imageSize(image, format) {
  return format === "png" ? { width: image.readUInt32BE(16), height: image.readUInt32BE(20) } : jpegSize(image);
}

/**
 * Window bounds that give the page an inner size of `view`, from the window's current bounds and the
 * page's current inner and outer size (inner to outer is Chrome's own frame and toolbar). Null while a
 * run emulates a device on the page: its outer size is then the device's, not the window's (measured:
 * outer 393x852 in a 1280x800 window), and sizing the window from it would grow it by the difference.
 * @param {{ width: number, height: number }} view @param {{ width: number, height: number }} bounds
 * @param {{ width: number, height: number, outerWidth: number, outerHeight: number }} page
 */
export function boundsFor(view, bounds, page) {
  if (page.outerWidth !== bounds.width || page.outerHeight !== bounds.height) return null;
  return { width: bounds.width - page.width + view.width, height: bounds.height - page.height + view.height };
}

// ---------- the process ----------

/**
 * A page of the space the live process is attached to. `contexts` maps a frame to the guard world's
 * execution context in it. `emulated`: a run emulates a device on it, so its window is not fitted.
 * @typedef {{ targetId: string, label: string, sessionId: string, url: string, title: string, mainFrame?: string, contexts: Map<string, number>, own: boolean, emulated?: boolean }} Attached
 */
/**
 * Something on the page that waits for the user's answer in Baton.
 * @typedef {{ kind: "dialog", sessionId: string, requestId: string }
 *   | { kind: "leave", sessionId: string }
 *   | { kind: "select", sessionId: string, contextId: number }
 *   | { kind: "file-chooser", sessionId: string, backendNodeId: number }} Pending
 */

/**
 * Starts the live process for one space. Resolves with the port and token once it listens, and
 * `done` resolves when it has stopped (the space finished, `stopped` resolved, or Chrome went away).
 * @param {Paths} p @param {number} port @param {number} id @param {{ stopped: Promise<void> }} io
 */
export async function startLive(p, port, id, io) {
  const loaded = loadSpace(p, id);
  if (loaded.state === "missing") throw new BatonError("not-found", `there is no task space ${id}; \`baton status\` lists them`);
  if (loaded.state === "finished") throw new BatonError("not-found", `task space ${id} is finished`);
  const st = await browserState(p, port);
  if (st.state !== "running") throw new BrowserUnavailableError(`the agent browser is ${st.state}`);
  redirectOpens(p, st.pid, st.port);
  const cdp = await connectCdp(st.wsUrl);
  try {
    const live = new Live(p, id, cdp);
    await live.start();
    const token = randomBytes(32).toString("hex");
    const server = await listen(token, (ws) => live.connect(ws));
    const done = live.run(io.stopped).finally(() => server.close());
    return { port: /** @type {import("node:net").AddressInfo} */ (server.address()).port, token, done };
  } catch (e) {
    cdp.close();
    throw e;
  }
}

/**
 * A WebSocket server on 127.0.0.1 that takes a client only with the token in the URL and our own Host,
 * so a web page in any browser on this Mac cannot connect (DNS rebinding included).
 * @param {string} token @param {(ws: Socket) => void} onClient @returns {Promise<WebSocketServer>}
 */
function listen(token, onClient) {
  const expected = Buffer.from(token);
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    maxPayload: 4 << 20,
    verifyClient: ({ req }, done) => {
      const url = new URL(req.url ?? "/", "http://x");
      const given = Buffer.from(url.searchParams.get("token") ?? "");
      const { port } = /** @type {import("node:net").AddressInfo} */ (wss.address());
      const ok = given.length === expected.length && timingSafeEqual(given, expected) && req.headers.host === `127.0.0.1:${port}`;
      done(ok, ok ? undefined : 403);
    },
  });
  wss.on("connection", onClient);
  return new Promise((resolve, reject) => {
    wss.once("listening", () => resolve(wss));
    wss.once("error", reject);
  });
}

export class Live {
  /** @param {Paths} p @param {number} id @param {Cdp} cdp */
  constructor(p, id, cdp) {
    this.p = p;
    this.id = id;
    this.cdp = cdp;
    /** @type {Map<string, Attached>} */
    this.pages = new Map();
    /** @type {Map<string, Promise<Attached | undefined>>} */
    this.attaching = new Map();
    /** @type {string | null} the followed page's target id */
    this.followed = null;
    /** @type {{ control: Control, helpReason: string | null, agentAttached: boolean }} */
    this.state = { control: null, helpReason: null, agentAttached: false };
    /** @type {Socket | null} */
    this.client = null;
    /** @type {{ width: number, height: number, dpr: number } | null} */
    this.view = null;
    this.stream = { wanted: false, on: false, nextAck: 0, lastData: "", lastFrameAt: 0, lastSharp: 0, css: { width: 0, height: 0 }, settle: /** @type {NodeJS.Timeout | undefined} */ (undefined) };
    /** @type {Map<number, { width: number, height: number }>} the window sizes to put back, by window id */
    this.restore = new Map();
    /** @type {Map<string, Pending>} */
    this.pending = new Map();
    /** The newest timeline line seen, so only a new one moves the view to its page. */
    this.lastLine = "";
    this.input = Promise.resolve();
    /** @type {number | undefined} a lease holder the user's input already waited LET_GO_MS for */
    this.outwaited = undefined;
    /** @type {Promise<void>} */
    this.switching = Promise.resolve();
    /** @type {{ x: number, y: number } | null} */
    this.pointer = null;
    this.pointerAt = 0;
    this.moveQueued = false;
    this.lastCursor = "";
    this.finished = false;
  }

  /** The space's pages are attached and one is followed before the port is announced. */
  async start() {
    this.cdp.on((e) => this.onEvent(e));
    await this.cdp.send("Target.setDiscoverTargets", { discover: true });
    if (!(await this.tick())) throw new BatonError("not-found", `task space ${this.id} is finished`);
    if (!this.followed) throw new BatonError("not-found", `task space ${this.id} has no open page to show`);
  }

  /** @param {Promise<void>} stopped */
  async run(stopped) {
    let stop = false;
    stopped.then(() => (stop = true));
    this.cdp.closed.then(() => (stop = true));
    try {
      while (!stop) {
        await Promise.race([stopped, this.cdp.closed, sleep(TICK_MS)]);
        if (stop) break;
        if (!(await this.tick().catch(() => true))) {
          this.send({ type: "finished" });
          this.finished = true;
          break;
        }
      }
    } finally {
      await this.cleanup();
    }
  }

  // ---------- following the space ----------

  /** Reads the space from disk and Chrome, and catches up. @returns {Promise<boolean>} false once the space is gone */
  async tick() {
    const loaded = loadSpace(this.p, this.id);
    if (loaded.state !== "live") return false;
    const record = loaded.record;
    const control = readControl(this.p, this.id);
    const agentAttached = leaseHolder(this.p, this.id) !== undefined;
    const next = { control, helpReason: control === "user" ? (record.helpReason ?? null) : null, agentAttached };
    const was = this.state;
    this.state = next;
    if (JSON.stringify(was) !== JSON.stringify(next)) {
      this.send({ type: "state", ...next });
      if (was.control !== control) await this.controlChanged(control);
      // A run's end clears the dialog flag in its pages; the live view still answers them.
      if (was.agentAttached && !agentAttached) for (const pg of this.pages.values()) this.evaluate(pg, DIALOG_ATTACH);
    }

    const { targetInfos } = await this.cdp.send("Target.getTargets");
    const open = new Map(/** @type {any[]} */ (targetInfos).filter((t) => t.type === "page").map((t) => [t.targetId, t]));
    for (const pg of record.pages) if (open.has(pg.targetId) && !this.pages.has(pg.targetId)) await this.attach(pg.targetId, pg.label, false);
    for (const [targetId, pg] of this.pages) {
      const rec = record.pages.find((r) => r.targetId === targetId);
      if (rec) pg.label = rec.label;
      if (!open.has(targetId)) this.forget(targetId);
    }

    const lines = readActions(this.p, this.id);
    const newest = lines.at(-1);
    const key = newest ? JSON.stringify(newest) : "";
    const moved = key !== this.lastLine;
    this.lastLine = key;
    // A new action shows the agent's page again; otherwise the view stays where the user put it.
    if (moved || !this.followed || !this.pages.has(this.followed)) {
      const want = currentPage(record, this.pages, lines)?.targetId ?? [...this.pages.keys()].at(-1);
      if (want) await this.follow(want);
    }
    // Emulation ends with the agent's resetEmulation() (a new line) or with its run (the lease drops),
    // and only then can the window be fitted.
    const followed = this.followed ? this.pages.get(this.followed) : undefined;
    if (followed?.emulated && (moved || was.agentAttached !== agentAttached)) await this.fitWindow(followed);
    return true;
  }

  /**
   * Attaches to a page and installs the dialog replacement and the guards. Idempotent per target.
   * @param {string} targetId @param {string} label @param {boolean} own a window the live view opened itself
   */
  attach(targetId, label, own) {
    const existing = this.pages.get(targetId);
    if (existing) return Promise.resolve(existing);
    let pending = this.attaching.get(targetId);
    if (pending) return pending;
    pending = (async () => {
      try {
        const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
        /** @type {Attached} */
        const pg = { targetId, label, sessionId, url: "", title: "", contexts: new Map(), own };
        this.pages.set(targetId, pg);
        const send = (/** @type {string} */ m, /** @type {object} */ params = {}) => this.cdp.send(m, params, sessionId);
        // Scripts for new documents take effect only with Page on, and the binding must exist before the
        // guard world is made, so these go in order.
        await send("Page.enable");
        await send("Runtime.enable");
        await send("Runtime.addBinding", { name: GUARD_BINDING, executionContextName: GUARD_WORLD });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: GUARD_SCRIPT, worldName: GUARD_WORLD, runImmediately: true });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: DIALOG_SHIM, runImmediately: true });
        await send("Fetch.enable", { patterns: [{ urlPattern: `${DIALOG_URL}*`, requestStage: "Request" }] });
        await send("Page.setInterceptFileChooserDialog", { enabled: true });
        // Background windows are unfocused; with focus emulation the page shows its caret and focus styles.
        await send("Emulation.setFocusEmulationEnabled", { enabled: true });
        const { frameTree } = await send("Page.getFrameTree");
        pg.mainFrame = frameTree.frame.id;
        pg.url = frameTree.frame.url;
        const { targetInfo } = await this.cdp.send("Target.getTargetInfo", { targetId });
        if (targetInfo) pg.title = targetInfo.title;
        return pg;
      } catch {
        this.pages.delete(targetId);
        return undefined;
      } finally {
        this.attaching.delete(targetId);
      }
    })();
    this.attaching.set(targetId, pending);
    return pending;
  }

  /** @param {string} targetId */
  forget(targetId) {
    const sessionId = this.pages.get(targetId)?.sessionId;
    this.pages.delete(targetId);
    for (const [id, w] of this.pending) if (w.sessionId === sessionId) this.pending.delete(id);
    if (this.followed === targetId) {
      this.followed = null;
      this.stopStream();
    }
  }

  /**
   * Shows another page: the old one gets its window size back, the new one the view's. Switches run one
   * at a time, in the order asked. Two at once both read the old page as followed, and the user's
   * switch back to p1 was lost under a popup's switch that finished later (measured).
   * @param {string} targetId
   */
  follow(targetId) {
    this.switching = this.switching.then(() => this.switchTo(targetId)).catch(() => {});
    return this.switching;
  }

  /** @param {string} targetId */
  async switchTo(targetId) {
    const pg = this.pages.get(targetId);
    if (!pg || this.followed === targetId) return;
    const old = this.followed ? this.pages.get(this.followed) : undefined;
    await this.stopStream();
    if (old) await this.restoreWindow(old);
    this.followed = targetId;
    this.sendPage(pg, false);
    await this.fitWindow(pg);
    await this.startStream();
  }

  /** @param {Attached} pg @param {boolean} navigated */
  sendPage(pg, navigated) {
    this.send({ type: "page", targetId: pg.targetId, label: pg.label, url: pg.url, title: pg.title, navigated });
  }

  // ---------- the window ----------

  /** @param {Attached} pg */
  async fitWindow(pg) {
    if (!this.view) return;
    try {
      const { windowId, bounds } = await this.cdp.send("Browser.getWindowForTarget", { targetId: pg.targetId });
      if (bounds.windowState !== "normal") return;
      if (!this.restore.has(windowId)) this.restore.set(windowId, { width: bounds.width, height: bounds.height });
      const page = await this.evaluate(pg, "({ width: innerWidth, height: innerHeight, outerWidth, outerHeight })", false);
      if (!page) return;
      const want = boundsFor(this.view, bounds, page);
      pg.emulated = want === null;
      if (want && want.width !== bounds.width || want.height !== bounds.height) await this.cdp.send("Browser.setWindowBounds", { windowId, bounds: want });
    } catch {
      // A window Chrome will not resize (minimized, closing) keeps its size; frames carry the real size.
    }
  }

  /** @param {Attached} pg */
  async restoreWindow(pg) {
    try {
      const { windowId } = await this.cdp.send("Browser.getWindowForTarget", { targetId: pg.targetId });
      const size = this.restore.get(windowId);
      if (!size) return;
      this.restore.delete(windowId);
      await this.cdp.send("Browser.setWindowBounds", { windowId, bounds: size });
    } catch {}
  }

  // ---------- streaming ----------

  async startStream() {
    const pg = this.followed ? this.pages.get(this.followed) : undefined;
    if (!pg || !this.stream.wanted || this.stream.on || !this.client) return;
    this.stream.on = true;
    this.stream.nextAck = 0;
    this.stream.lastData = "";
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 }, pg.sessionId).catch(() => (this.stream.on = false));
  }

  async stopStream() {
    clearTimeout(this.stream.settle);
    if (!this.stream.on) return;
    this.stream.on = false;
    const pg = this.followed ? this.pages.get(this.followed) : undefined;
    if (pg) await this.cdp.send("Page.stopScreencast", {}, pg.sessionId).catch(() => {});
  }

  /** @param {Attached} pg @param {{ data: string, metadata: any, sessionId: number }} e */
  onFrame(pg, e) {
    const ack = () => this.cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }, pg.sessionId).catch(() => {});
    if (!this.stream.on || pg.targetId !== this.followed) return void ack();
    // Chrome keeps at most two frames unacknowledged and captures the next only when one is acked, so
    // acks spaced FRAME_MS apart hold it to 30 fps, and the frames above that are never encoded.
    const now = Date.now();
    const at = Math.max(now, this.stream.nextAck);
    this.stream.nextAck = at + FRAME_MS;
    if (at > now) setTimeout(ack, at - now);
    else ack();
    // A repaint that changes nothing is not news; the sharp capture below causes one every time.
    if (e.data === this.stream.lastData) return;
    this.stream.lastData = e.data;
    this.stream.css = { width: Math.round(e.metadata.deviceWidth), height: Math.round(e.metadata.deviceHeight) };
    const image = Buffer.from(e.data, "base64");
    if ((this.client?.bufferedAmount ?? 0) < BACKLOG_BYTES) this.sendFrame(pg, image, "jpeg", false);
    // A page that keeps changing a little, such as a focused field's caret, never settles. It still
    // gets a sharp frame every SHARP_EVERY_MS, while an animation (frames closer than SLOW_FRAME_MS) gets none.
    const slow = now - this.stream.lastFrameAt >= SLOW_FRAME_MS;
    this.stream.lastFrameAt = now;
    const overdue = slow && now - this.stream.lastSharp >= SHARP_EVERY_MS;
    clearTimeout(this.stream.settle);
    this.stream.settle = setTimeout(() => this.sharpFrame(pg), overdue ? OVERDUE_MS : SETTLE_MS);
  }

  /** @param {Attached} pg */
  async sharpFrame(pg) {
    if (!this.stream.on || pg.targetId !== this.followed) return;
    this.stream.lastSharp = Date.now();
    const shot = await this.cdp.send("Page.captureScreenshot", { format: "png" }, pg.sessionId).catch(() => null);
    if (shot && this.stream.on && pg.targetId === this.followed) this.sendFrame(pg, Buffer.from(shot.data, "base64"), "png", true);
  }

  /** @param {Attached} pg @param {Buffer} image @param {"jpeg" | "png"} format @param {boolean} sharp */
  sendFrame(pg, image, format, sharp) {
    let size;
    try {
      size = imageSize(image, format);
    } catch {
      return;
    }
    const { width, height } = size;
    const meta = { format, width, height, cssWidth: this.stream.css.width || width, cssHeight: this.stream.css.height || height, targetId: pg.targetId, sharp };
    this.client?.send(encodeFrame(meta, image));
  }

  // ---------- the client ----------

  /** @param {Socket} ws */
  connect(ws) {
    if (this.client) this.client.close(4000, "another client connected");
    this.client = ws;
    this.stream.wanted = false;
    this.stopStream();
    ws.on("message", (data, binary) => {
      if (binary) return;
      const m = parseClientMessage(String(data));
      if (m) this.onClient(m).catch(() => {});
    });
    ws.on("close", () => {
      if (this.client !== ws) return;
      this.client = null;
      this.stream.wanted = false;
      this.stopStream();
    });
    this.send({ type: "state", ...this.state });
    const pg = this.followed ? this.pages.get(this.followed) : undefined;
    if (pg) this.sendPage(pg, false);
    if (this.finished) this.send({ type: "finished" });
  }

  /** @param {object} message */
  send(message) {
    if (this.client?.readyState === 1) this.client.send(JSON.stringify(message));
  }

  /** @param {ClientMessage} m */
  async onClient(m) {
    if (isInput(m)) {
      const gate = inputGate(readControl(this.p, this.id));
      if (!gate.ok) {
        if (startsGesture(m)) this.send({ type: "refused", reason: gate.reason });
        return;
      }
      return this.onInput(m);
    }
    switch (m.type) {
      case "view": {
        this.view = { width: m.width, height: m.height, dpr: m.dpr };
        const pg = this.followed ? this.pages.get(this.followed) : undefined;
        if (pg) await this.fitWindow(pg);
        return;
      }
      case "stream":
        this.stream.wanted = m.on;
        return m.on ? this.startStream() : this.stopStream();
      case "follow":
        return this.follow(m.targetId);
    }
  }

  /** Input goes out in order; consecutive pointer moves collapse into the newest. @param {ClientMessage} m */
  onInput(m) {
    switch (m.type) {
      case "dialog": {
        const w = this.pending.get(m.id);
        if (w?.kind !== "dialog" && w?.kind !== "leave") return;
        return void this.answer(m.id, w, { accept: m.accept, text: m.text });
      }
      case "select": {
        const w = this.pending.get(m.id);
        if (w?.kind !== "select") return;
        this.pending.delete(m.id);
        return void this.cdp.send("Runtime.evaluate", { expression: pickOption(m.index), contextId: w.contextId }, w.sessionId).catch(() => {});
      }
      case "files": {
        const w = this.pending.get(m.id);
        if (w?.kind !== "file-chooser") return;
        this.pending.delete(m.id);
        if (m.paths.length) this.cdp.send("DOM.setFileInputFiles", { files: m.paths, backendNodeId: w.backendNodeId }, w.sessionId).catch(() => {});
        return;
      }
    }
    const pg = this.followed ? this.pages.get(this.followed) : undefined;
    const command = inputCommand(m);
    if (!pg || !command) return;
    if (m.type === "mouse" && m.event === "mouseMoved") {
      this.pointer = { x: m.x, y: m.y };
      if (this.moveQueued) return;
      this.moveQueued = true;
    }
    this.input = this.input.then(async () => {
      await this.untilRunLetsGo();
      if (m.type === "mouse" && m.event === "mouseMoved") {
        this.moveQueued = false;
        const at = /** @type {{ x: number, y: number }} */ (this.pointer);
        await this.cdp.send(command.method, { ...command.params, x: at.x, y: at.y }, pg.sessionId).catch(() => {});
        return this.probePointer(pg, at);
      }
      await this.cdp.send(command.method, command.params, pg.sessionId).catch(() => {});
      if ((m.type === "mouse" && m.event === "mouseReleased") || m.type === "key" || m.type === "text") this.sendCaret(pg);
    });
  }

  /**
   * Holds the user's input, in order, while a run still holds the lease of the space the user took,
   * until the run lets go or LET_GO_MS pass. A run waiting in `requestHelp` holds the lease on purpose
   * and drives nothing, so input during a help request never waits.
   */
  async untilRunLetsGo() {
    const pid = leaseHolder(this.p, this.id);
    if (pid === undefined || pid === this.outwaited) return;
    const loaded = loadSpace(this.p, this.id);
    if (loaded.state === "live" && loaded.record.helpReason) return;
    const until = Date.now() + LET_GO_MS;
    while (leaseHolder(this.p, this.id) === pid) {
      if (Date.now() >= until) return void (this.outwaited = pid);
      await sleep(20);
    }
  }

  /** @param {Attached} pg @param {{ x: number, y: number }} at */
  async probePointer(pg, at) {
    const now = Date.now();
    if (now - this.pointerAt < POINTER_MS) return;
    this.pointerAt = now;
    const cursor = await this.evaluate(pg, cursorAt(at.x, at.y));
    if (typeof cursor === "string" && cursor !== this.lastCursor) {
      this.lastCursor = cursor;
      this.send({ type: "pointer", cursor });
    }
  }

  /** @param {Attached} pg */
  async sendCaret(pg) {
    this.send({ type: "caret", rect: (await this.evaluate(pg, CARET)) ?? null });
  }

  // ---------- page events ----------

  /** @param {CdpEvent} e */
  onEvent(e) {
    if (e.method === "Target.targetCreated") return void this.onTargetCreated(e.params.targetInfo);
    if (e.method === "Target.targetInfoChanged") return this.onTargetInfo(e.params.targetInfo);
    if (e.method === "Target.targetDestroyed" || e.method === "Target.detachedFromTarget") {
      if (e.params.targetId && this.pages.has(e.params.targetId)) this.forget(e.params.targetId);
      return;
    }
    const pg = e.sessionId ? [...this.pages.values()].find((x) => x.sessionId === e.sessionId) : undefined;
    if (!pg) return;
    switch (e.method) {
      case "Page.screencastFrame":
        return this.onFrame(pg, e.params);
      case "Runtime.executionContextCreated": {
        const ctx = e.params.context;
        if (ctx.name !== GUARD_WORLD) return;
        pg.contexts.set(ctx.auxData?.frameId, ctx.id);
        return void this.cdp.send("Runtime.evaluate", { expression: guardState({ on: true, user: this.state.control === "user" }), contextId: ctx.id }, pg.sessionId).catch(() => {});
      }
      case "Runtime.executionContextDestroyed":
        for (const [frame, id] of pg.contexts) if (id === e.params.executionContextId) pg.contexts.delete(frame);
        return;
      case "Runtime.executionContextsCleared":
        return void pg.contexts.clear();
      case "Runtime.bindingCalled":
        if (e.params.name === GUARD_BINDING) this.onGuard(pg, e.params.payload, e.params.executionContextId);
        return;
      case "Fetch.requestPaused":
        return this.onDialog(pg, e.params);
      case "Page.javascriptDialogOpening":
        return this.onLeave(pg, e.params);
      case "Page.javascriptDialogClosed":
        // Answered in the agent's window, or by a run taking the space back.
        for (const [id, w] of this.pending) if (w.kind === "leave" && w.sessionId === pg.sessionId) this.drop(id);
        return;
      case "Page.fileChooserOpened":
        return this.onFileChooser(pg, e.params);
      case "Page.frameNavigated":
        if (e.params.frame.parentId) return;
        pg.mainFrame = e.params.frame.id;
        pg.url = e.params.frame.url;
        if (pg.targetId === this.followed) this.sendPage(pg, true);
        return;
      case "Page.navigatedWithinDocument":
        if (e.params.frameId !== pg.mainFrame) return;
        pg.url = e.params.url;
        if (pg.targetId === this.followed) this.sendPage(pg, true);
        return;
    }
  }

  /** A window opened by a page we follow (window.open, a form with a target) is followed in turn. @param {any} info */
  async onTargetCreated(info) {
    if (info.type !== "page" || !info.openerId || !this.pages.has(info.openerId)) return;
    const opener = /** @type {Attached} */ (this.pages.get(info.openerId));
    const pg = await this.attach(info.targetId, `${opener.label} popup`, true);
    if (!pg) return;
    this.send({ type: "popup", targetId: info.targetId, url: info.url });
    await this.follow(info.targetId);
  }

  /** @param {any} info */
  onTargetInfo(info) {
    const pg = this.pages.get(info.targetId);
    if (!pg || (pg.title === info.title && pg.url === info.url)) return;
    const titleOnly = pg.url === info.url;
    pg.title = info.title;
    pg.url = info.url;
    if (titleOnly && pg.targetId === this.followed) this.sendPage(pg, false);
  }

  /** @param {Attached} pg @param {string} payload @param {number} contextId */
  async onGuard(pg, payload, contextId) {
    const g = parseGuardEvent(payload);
    if (!g) return;
    if (g.kind === "contextmenu") return this.send({ type: "contextmenu", x: g.x, y: g.y, link: g.link, selection: g.selection });
    if (g.kind === "select") {
      const id = randomUUID();
      this.pending.set(id, { kind: "select", sessionId: pg.sessionId, contextId });
      return this.send({ type: "select", id, rect: g.rect, options: g.options, selected: g.selected });
    }
    // A link with a target, clicked by the user: a background window Baton follows, never Chrome's own.
    if (this.state.control !== "user") return;
    const size = this.view ?? { width: WINDOW.width, height: WINDOW.height };
    const { targetId } = await this.cdp.send("Target.createTarget", { url: g.url, newWindow: true, background: true, left: WINDOW.left, top: WINDOW.top, width: size.width, height: size.height });
    const opened = await this.attach(targetId, `${pg.label} tab`, true);
    if (opened) await this.follow(targetId);
  }

  /**
   * A dialog request from DIALOG_SHIM. While the user holds the space Baton shows it; while a run holds
   * the lease it is the run's (passed on, see src/dialogs.js); with neither, it is answered at once as
   * Chrome does for a background tab.
   * @param {Attached} pg @param {{ requestId: string, request: { postData?: string } }} e
   */
  onDialog(pg, e) {
    const send = (/** @type {string} */ m, /** @type {object} */ params) => this.cdp.send(m, params, pg.sessionId).catch(() => {});
    const control = readControl(this.p, this.id);
    if (control === "user" && this.client) {
      const ask = parseDialogRequest(e.request.postData);
      const id = randomUUID();
      this.pending.set(id, { kind: "dialog", sessionId: pg.sessionId, requestId: e.requestId });
      if (pg.targetId !== this.followed) this.follow(pg.targetId);
      return void this.send({ type: "dialog", id, dialog: ask.type, message: ask.message, defaultValue: ask.defaultValue });
    }
    // With no window to show it in, a user who holds the space is working in the agent's window, where
    // the request's failure brings back Chrome's own dialog.
    if (control === "user" || leaseHolder(this.p, this.id) !== undefined) return void send("Fetch.continueRequest", { requestId: e.requestId });
    send("Fetch.fulfillRequest", dialogFulfill(e.requestId, { accept: false }));
  }

  /**
   * Chrome's own "Leave site?", which a page the user holds asks before its unsaved input is left. It
   * cannot go through DIALOG_URL (see UNLOAD_SHIM), and it shows in the agent's background window, so
   * Baton shows it as a confirm while its window is open. @param {Attached} pg @param {{ type: string }} e
   */
  onLeave(pg, e) {
    if (e.type !== "beforeunload" || readControl(this.p, this.id) !== "user" || !this.client) return;
    const id = randomUUID();
    this.pending.set(id, { kind: "leave", sessionId: pg.sessionId });
    if (pg.targetId !== this.followed) this.follow(pg.targetId);
    this.send({ type: "dialog", id, dialog: "confirm", message: "Leave site? Changes you made may not be saved.", defaultValue: "" });
  }

  /** Answers a dialog Baton shows and closes it in the window. @param {string} id @param {Pending} w @param {{ accept: boolean, text?: string }} a */
  answer(id, w, a) {
    if (w.kind === "dialog") this.cdp.send("Fetch.fulfillRequest", dialogFulfill(w.requestId, a), w.sessionId).catch(() => {});
    if (w.kind === "leave") this.cdp.send("Page.handleJavaScriptDialog", { accept: a.accept }, w.sessionId).catch(() => {});
    this.drop(id);
  }

  /** @param {string} id */
  drop(id) {
    const w = this.pending.get(id);
    this.pending.delete(id);
    if (w?.kind === "dialog" || w?.kind === "leave") this.send({ type: "dialog-closed", id });
  }

  /** @param {Attached} pg @param {{ mode: string, backendNodeId: number }} e */
  onFileChooser(pg, e) {
    if (this.state.control !== "user" || !this.client) return;
    const id = randomUUID();
    this.pending.set(id, { kind: "file-chooser", sessionId: pg.sessionId, backendNodeId: e.backendNodeId });
    this.send({ type: "file-chooser", id, multiple: e.mode === "selectMultiple" });
  }

  /** @param {Control} control */
  async controlChanged(control) {
    const user = control === "user";
    for (const pg of this.pages.values()) for (const contextId of pg.contexts.values()) this.cdp.send("Runtime.evaluate", { expression: guardState({ on: true, user }), contextId }, pg.sessionId).catch(() => {});
    if (user) return;
    // Nobody is left to answer what Baton shows: dialogs are dismissed (Stay, for "Leave site?"), the rest is dropped.
    for (const [id, w] of this.pending) this.answer(id, w, { accept: false });
  }

  /**
   * Evaluates in the page's main frame: in the guard world when `guardWorld`, which page scripts cannot see.
   * @param {Attached} pg @param {string} expression @param {boolean} [guardWorld]
   */
  async evaluate(pg, expression, guardWorld = true) {
    const contextId = guardWorld && pg.mainFrame ? pg.contexts.get(pg.mainFrame) : undefined;
    if (guardWorld && contextId === undefined) return undefined;
    const r = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: true, ...(contextId === undefined ? {} : { contextId }) }, pg.sessionId).catch(() => null);
    return r?.result?.value;
  }

  async cleanup() {
    await this.stopStream();
    for (const [id, w] of this.pending) this.answer(id, w, { accept: false });
    const runAttached = leaseHolder(this.p, this.id) !== undefined;
    await Promise.all(
      [...this.pages.values()].map(async (pg) => {
        await this.restoreWindow(pg);
        for (const contextId of pg.contexts.values()) await this.cdp.send("Runtime.evaluate", { expression: guardState({ on: false, user: false }), contextId }, pg.sessionId).catch(() => {});
        if (!runAttached) await this.evaluate(pg, DIALOG_DETACH, false);
      }),
    );
    // Windows Baton opened for the user's links go with the space.
    if (this.finished) for (const pg of this.pages.values()) if (pg.own) await this.cdp.send("Target.closeTarget", { targetId: pg.targetId }).catch(() => {});
    this.client?.close(1000, this.finished ? "finished" : "stopped");
    this.cdp.close();
  }
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

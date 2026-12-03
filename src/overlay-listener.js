// @ts-check
// One detached process per agent Chrome, not part of `baton run`, so the overlay's buttons work and the
// overlay comes back after a reload while no run is attached.
//   node overlay-listener.js <home> <port> <chrome pid>

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectCdp, getJson } from "./cdp.js";
import { VERSION } from "./install.js";
import { overlayPages, parseOverlayMessage, readOverlaySettings } from "./overlay.js";
import { OVERLAY_BINDING, OVERLAY_SOURCE, OVERLAY_WORLD } from "./overlay-page.js";
import { controlSpace } from "./space.js";
import { ensureDirs, isAlive, paths, tryLock } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./overlay-page.js").OverlayView} OverlayView */

/** A last look at spaces and pages in case a file event or target event was missed. */
const SWEEP_MS = 3_000;
/** How long the bar shows "Stopped" before Stop closes its window; the agent is stopped at once. */
const STOP_LINGER_MS = 900;
/**
 * The longest a page call may take. A page showing alert() or confirm() answers nothing until it closes,
 * and must not hold up the other pages; its view is sent again on the next pass.
 */
const PAGE_MS = 1_500;

/**
 * Runs until the Chrome it serves goes away. Returns without doing anything when another listener
 * holds the lock.
 * @param {Paths} p @param {number} port @param {number} chromePid
 */
export async function runOverlayListener(p, port, chromePid) {
  // A listener of an older version that was just told to go may hold the lock for a moment.
  let lock = tryLock(path.join(p.home, "overlay-listener.lock"));
  for (let i = 0; i < 20 && "holder" in lock; i++) {
    await new Promise((r) => setTimeout(r, 100));
    lock = tryLock(path.join(p.home, "overlay-listener.lock"));
  }
  if ("holder" in lock) return;
  try {
    const tmp = `${p.overlayListener}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, chrome: chromePid, version: VERSION, entry: fileURLToPath(import.meta.url) }), { mode: 0o600 });
    fs.renameSync(tmp, p.overlayListener);
  } catch {}
  const { webSocketDebuggerUrl } = /** @type {{ webSocketDebuggerUrl: string }} */ (await getJson(port, "/json/version"));
  const cdp = await connectCdp(webSocketDebuggerUrl);
  const listener = new OverlayListener(p, cdp, port);
  await listener.start();
  const alive = setInterval(() => isAlive(chromePid) || cdp.close(), 2_000);
  await cdp.closed;
  clearInterval(alive);
  listener.stop();
  lock.release();
}

/** @typedef {{ sessionId: string, spaceId: number, contextId?: number, shown?: string }} Attached */

export class OverlayListener {
  #p;
  #cdp;
  #port;
  /** @type {Map<string, Attached>} */
  #attachedByTarget = new Map();
  /** @type {Map<string, Promise<void>>} */
  #attaching = new Map();
  /** @type {Set<string>} */
  #openPages = new Set();
  /** @type {Map<string, { spaceId: number, view: OverlayView }>} */
  #want = new Map();
  /** @type {fs.FSWatcher[]} */
  #watchers = [];
  /** @type {NodeJS.Timeout | undefined} */
  #sweep;
  /** @type {NodeJS.Timeout | undefined} */
  #soon;
  #refreshing = Promise.resolve();

  /** @param {Paths} p @param {import("./cdp.js").Cdp} cdp @param {number} port */
  constructor(p, cdp, port) {
    this.#p = p;
    this.#cdp = cdp;
    this.#port = port;
  }

  async start() {
    this.#cdp.on((e) => this.#onEvent(e));
    await this.#cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetInfos } = await this.#cdp.send("Target.getTargets");
    for (const t of targetInfos) if (t.type === "page") this.#openPages.add(t.targetId);
    for (const dir of [this.#p.spaces, this.#p.home]) {
      try {
        this.#watchers.push(fs.watch(dir, () => this.refreshSoon()));
      } catch {}
    }
    this.#sweep = setInterval(() => this.refreshSoon(), SWEEP_MS);
    await this.refresh();
  }

  stop() {
    for (const w of this.#watchers) w.close();
    clearInterval(this.#sweep);
    clearTimeout(this.#soon);
  }

  refreshSoon() {
    if (this.#soon) return;
    this.#soon = setTimeout(() => {
      this.#soon = undefined;
      this.refresh().catch(() => {});
    }, 30);
  }

  /** Serialized: each pass sees the attachments the previous one made. */
  refresh() {
    this.#refreshing = this.#refreshing.then(() => this.#refresh()).catch(() => {});
    return this.#refreshing;
  }

  async #refresh() {
    let want;
    try {
      want = overlayPages(this.#p, readOverlaySettings(this.#p));
    } catch {
      return;
    }
    this.#want = want;
    const gone = [...this.#attachedByTarget].filter(([targetId]) => !want.has(targetId) || !this.#openPages.has(targetId));
    await Promise.all(gone.map(([targetId, a]) => this.#detach(targetId, a)));
    await Promise.all(
      [...want].filter(([targetId]) => this.#openPages.has(targetId)).map(([targetId, w]) => {
        const a = this.#attachedByTarget.get(targetId);
        if (!a) return this.#attach(targetId, w.spaceId);
        return a.contextId === undefined ? this.#reinject(targetId, a) : this.#show(a, w.view);
      }),
    );
  }

  /** A call to one page, given up after PAGE_MS. @param {string} sessionId @param {string} method @param {object} [params] */
  #toPage(sessionId, method, params = {}) {
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${method}: no answer from the page`)), PAGE_MS)));
    return Promise.race([this.#cdp.send(method, params, sessionId), late]).finally(() => clearTimeout(timer));
  }

  /** @param {string} targetId @param {number} spaceId */
  #attach(targetId, spaceId) {
    const pending = this.#attaching.get(targetId);
    if (pending) return pending;
    const work = (async () => {
      const { sessionId } = await this.#cdp.send("Target.attachToTarget", { targetId, flatten: true });
      /** @type {Attached} */
      const a = { sessionId, spaceId };
      this.#attachedByTarget.set(targetId, a);
      try {
        // For Page.frameNavigated: each new document gets the overlay again.
        await this.#toPage(sessionId, "Page.enable");
        const { frameTree } = await this.#toPage(sessionId, "Page.getFrameTree");
        await this.#inject(targetId, a, frameTree.frame.id);
      } catch {
        // Attached again on the next pass, once the page answers.
        if (this.#attachedByTarget.get(targetId) === a) this.#attachedByTarget.delete(targetId);
        await this.#cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
    })()
      .catch(() => {})
      .finally(() => this.#attaching.delete(targetId));
    this.#attaching.set(targetId, work);
    return work;
  }

  /**
   * The binding is added after the world exists: Chrome gives a binding named for a world only to that
   * world's contexts that exist when it is added (measured: not to the world an init script creates in a
   * new document, nor to a later createIsolatedWorld), and never to the page's own scripts.
   * @param {string} targetId @param {Attached} a @param {string} frameId
   */
  async #inject(targetId, a, frameId) {
    const send = (/** @type {string} */ method, /** @type {object} */ params = {}) => this.#toPage(a.sessionId, method, params);
    const { executionContextId } = await send("Page.createIsolatedWorld", { frameId, worldName: OVERLAY_WORLD });
    await send("Runtime.addBinding", { name: OVERLAY_BINDING, executionContextName: OVERLAY_WORLD });
    await send("Runtime.evaluate", { expression: OVERLAY_SOURCE, contextId: executionContextId });
    a.contextId = executionContextId;
    a.shown = undefined;
    const w = this.#want.get(targetId);
    if (w) await this.#show(a, w.view);
  }

  /** A page whose document lost the overlay, or never got it: injected again. @param {string} targetId @param {Attached} a */
  async #reinject(targetId, a) {
    try {
      const { frameTree } = await this.#toPage(a.sessionId, "Page.getFrameTree");
      await this.#inject(targetId, a, frameTree.frame.id);
    } catch {
      a.contextId = undefined;
    }
  }

  /** @param {string} targetId @param {Attached} a */
  async #detach(targetId, a) {
    this.#attachedByTarget.delete(targetId);
    // A page that says Stopped keeps saying it until its window closes or its own timer clears it.
    const stopped = a.shown !== undefined && JSON.parse(a.shown).mode === "stopped";
    if (this.#openPages.has(targetId) && !stopped) await this.#push(a, null).catch(() => {});
    await this.#cdp.send("Target.detachFromTarget", { sessionId: a.sessionId }).catch(() => {});
  }

  /** @param {Attached} a @param {OverlayView} view */
  async #show(a, view) {
    const json = JSON.stringify(view);
    if (a.contextId === undefined || a.shown === json) return;
    a.shown = json;
    await this.#push(a, view).catch((e) => {
      a.shown = undefined;
      // Its document went away under the call: the next pass injects the overlay into the new one.
      if (/context/i.test(String(e?.message))) a.contextId = undefined;
    });
  }

  /** @param {Attached} a @param {OverlayView | null} view */
  #push(a, view) {
    return this.#toPage(a.sessionId, "Runtime.evaluate", { expression: `globalThis.__batonOverlay?.(${JSON.stringify(view)})`, contextId: a.contextId });
  }

  /** @param {import("./cdp.js").CdpEvent} e */
  #onEvent(e) {
    switch (e.method) {
      case "Target.targetCreated":
        if (e.params.targetInfo.type === "page") {
          this.#openPages.add(e.params.targetInfo.targetId);
          this.refreshSoon();
        }
        return;
      case "Target.targetDestroyed":
        this.#openPages.delete(e.params.targetId);
        this.#attachedByTarget.delete(e.params.targetId);
        return;
      case "Target.detachedFromTarget":
        for (const [targetId, a] of this.#attachedByTarget) if (a.sessionId === e.params.sessionId) this.#attachedByTarget.delete(targetId);
        return;
      case "Page.frameNavigated":
        if (!e.params.frame.parentId) this.#onNavigated(e.sessionId, e.params.frame.id);
        return;
      case "Runtime.bindingCalled":
        if (e.params.name === OVERLAY_BINDING) this.#onMessage(e.sessionId, e.params.executionContextId, e.params.payload);
        return;
    }
  }

  /** @param {string | undefined} sessionId @param {string} frameId */
  #onNavigated(sessionId, frameId) {
    const entry = [...this.#attachedByTarget.entries()].find(([, a]) => a.sessionId === sessionId);
    if (entry) this.#inject(entry[0], entry[1], frameId).catch(() => (entry[1].contextId = undefined));
  }

  /** @param {string | undefined} sessionId @param {number} contextId @param {string} payload */
  #onMessage(sessionId, contextId, payload) {
    const entry = [...this.#attachedByTarget.entries()].find(([, a]) => a.sessionId === sessionId);
    const message = parseOverlayMessage(payload);
    if (!entry || !message) return;
    const [targetId, a] = entry;
    if (message.type === "ready") {
      if (a.contextId === contextId) return;
      a.contextId = contextId;
      a.shown = undefined;
      const w = this.#want.get(targetId);
      if (w) this.#show(a, w.view).catch(() => {});
      return;
    }
    controlSpace(this.#p, this.#port, a.spaceId, message.action, { linger: STOP_LINGER_MS })
      .catch(() => {})
      .finally(() => this.refresh());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [home, port, chromePid] = process.argv.slice(2);
  if (home && Number(port) > 0 && Number(chromePid) > 0) {
    const p = paths(home);
    ensureDirs(p);
    await runOverlayListener(p, Number(port), Number(chromePid)).catch(() => {});
  }
  process.exit(0);
}

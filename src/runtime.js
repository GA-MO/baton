// @ts-check
// The agent API (TaskSpace, Page) over one playwright-core connection. Agents see ego-browser's
// surface; behind it sit Playwright's auto-waiting and strict locators plus baton's policies:
// background windows, cross-process refs, leases, dialog quarantine, receipts, downloads.

import fs from "node:fs";
import path from "node:path";
import { types } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { WINDOW, notRendering, raiseAgentChrome, renders } from "./browser.js";
import { DIALOG_DETACH, DIALOG_SHIM, DIALOG_URL, UNLOAD_RESTORE, UNLOAD_SHIM, dialogFulfill, parseDialogRequest } from "./dialogs.js";
import { BatonError } from "./errors.js";
import { deltaView } from "./delta.js";
import { emptySnapshotNote, framePrefix, framesOf, isEmptySnapshot, keepResolved, labelRefs, nextRefTable, parseSnapshot, selectForAgent, translateRef } from "./refs.js";
import { MAX_ACTIONS, appendAction, keyName, loggedReceipt, readActions, safeUrl } from "./actions.js";
import { helpNotification, postNotification } from "./notify.js";
import { ConsoleLog, NO_EMULATION, NetworkLog, consoleLine, describeEmulation, emulationCommands, isFailure, networkLine, nextEmulation, publicEmulation, readBoxes, readLayout, readVitals, requestText } from "./inspect.js";
import { SelectorSyntaxError, parseSelector, soleRef } from "./selectors.js";
import { doingText, doingVerb, readableTarget, stepText, stepVerb } from "./step-words.js";
import { CLOSED_POPUP } from "./popup.js";
import { Inflight, NextDocument, domQuietInPage, loadingLimit, settle } from "./settle.js";
import { actionTimeout, isBlocked, notActionable, readCandidates } from "./actionable.js";
import { assertSelectValue, chooseOption, disabledOption, noNativeOption, notADropdown, readTarget, waitForOptions } from "./dropdown.js";
import { readOverlaySettings } from "./overlay.js";
import { OVERLAY_ATTR, OVERLAY_STEP_EVENT, OVERLAY_TAG, markStep, setOverlayAttr } from "./overlay-page.js";
import { detectAgent } from "./setup.js";
import { IDLE_FINISH_MINUTES, SpaceBusyError, acquireLease, clearUserControl, createSpace, finishSpace, hasBaseline, leaseHolder, listSpaces, loadSpace, readBaseline, readControl, reconcile, removeBaseline, saveSpace, writeBaseline, writeControl } from "./store.js";

/** @typedef {import("playwright-core").Browser} PwBrowser */
/** @typedef {import("playwright-core").BrowserContext} PwContext */
/** @typedef {import("playwright-core").Page} PwPage */
/** @typedef {import("playwright-core").Frame} PwFrame */
/** @typedef {import("playwright-core").Locator} PwLocator */
/** @typedef {import("playwright-core").CDPSession} CDPSession */
/** @typedef {import("playwright-core").Dialog} PwDialog */
/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {import("./store.js").SpaceRecord} SpaceRecord */
/** @typedef {import("./store.js").PageRecord} PageRecord */
/** @typedef {import("./store.js").Lock} Lock */
/** @typedef {import("./refs.js").RefTable} RefTable */

/** @typedef {{ type: string, message: string }} DialogInfo */
/** @typedef {{ url: string, title: string, dialogs: number }} PageView  `dialogs`: visible dialog and alertdialog elements */
/** @typedef {{ url?: { from: string, to: string }, title?: { from: string, to: string }, dialogs?: { from: number, to: number } }} PageChanges */
/** @typedef {import("./settle.js").Settled} Settled */
/**
 * `loading` is the URL the page started loading during the action and has not shown yet.
 * @typedef {{ popups: { label: string, targetId: string }[], dialog?: DialogInfo, settled?: Settled, loading?: string } & PageChanges} Receipt
 */
/** @typedef {{ kind: "unmanaged", targetId: string, title: string, url: string }} UnmanagedTab */
/** @typedef {{ url: string | RegExp } | { selector: string }} HelpCondition */
/** @typedef {import("./actions.js").ActionLine} ActionLine */
/** @typedef {import("./actions.js").Point} Point */
/**
 * What the timeline says about a call: `action` is its kind ("click", "fill", "wait", ...), `target`
 * a short description that never holds typed text, `label` the agent's own name for the step.
 * @typedef {{ action: string, target: string | null, label?: string }} Logged
 */
/**
 * One page action. `ready` waits until the action can run and sends nothing. `send` delivers it.
 * `effect` marks an action whose repeat could act twice on a site (a click, a key press, a selected
 * option, typed text, chosen files); navigation, hover, focus and fill are safe to repeat. `point`
 * gives a pointer action's viewport point once `ready` has scrolled the element into view. `reacts`,
 * read after `ready`, says for this one action whether the receipt waits for the page to settle.
 * `raw` marks mouse input at a point, which has no `ready`: the overlay's acting switch it turns on is
 * cleared only once the action is sent.
 * @typedef {{ name: string, effect: boolean, log: Logged, send: () => Promise<unknown>, point?: () => Promise<Point | null>, reacts?: () => Promise<boolean>, mark?: () => Promise<void> } & ({ raw?: undefined, ready?: () => Promise<unknown> } | { raw: true, ready?: undefined })} Action
 * A LocatorAction's `ready`, and `send` when the action has no `ready` and no `effect`, wait for the
 * element and send nothing until they can act; baton gives them the time they may wait. `blockers`
 * are the states Playwright waits out for this action that Baton reports after 1 s instead.
 * @typedef {{ verb: string, effect: boolean, action: string, label?: string, detail?: string, hidden?: boolean, timeout?: unknown, blockers?: import("./actionable.js").Blockers, ready?: (l: PwLocator, timeout: number) => Promise<unknown>, send: (l: PwLocator, timeout: number) => Promise<unknown>, point?: (l: PwLocator) => Promise<Point | null>, reacts?: (l: PwLocator) => Promise<boolean> }} LocatorAction
 */

/** @typedef {{ pw: PwPage, cdp: CDPSession, consoleLog: ConsoleLog, networkLog: NetworkLog, inflight: Inflight, next: NextDocument }} Bound */

export class StaleRefError extends Error {}

const CONSOLE_EVENTS = ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"];
const NETWORK_EVENTS = [
  "Network.requestWillBeSent",
  "Network.requestWillBeSentExtraInfo",
  "Network.responseReceived",
  "Network.responseReceivedExtraInfo",
  "Network.requestServedFromCache",
  "Network.loadingFinished",
  "Network.loadingFailed",
];
/** Characters of a response body request() returns unless told otherwise. */
const BODY_CAP = 64_000;

const ACTION_TIMEOUT = 10_000;
/**
 * How long an action keeps trying an element that is on screen but covered or disabled before it says
 * so. The action before it already waited for the page to settle, so a longer wait rarely helps.
 */
const BLOCKED_MS = 1_000;
const NAVIGATION_TIMEOUT = 30_000;
/** What a send returns when its input started a navigation that has not committed: the page answers nothing until it does, so the receipt reads nothing from it. */
const LOADING = Symbol("loading");
const EMPTY_SNAPSHOT_WAIT = 2_000;
const LOADING_POLL = 50;
/**
 * How long a click or key press waits for the page to open a panel or change its URL or title, so the
 * receipt can say so. Measured on a local page: a click that changes nothing takes about 130 ms with
 * it and 50 ms without, so other actions do not wait.
 */
/** How long the page may take to answer a receipt's read before baton gives up on it. */
const VIEW_TIMEOUT = 1_000;
const NEXT_MARK_TIMEOUT = 1_500;
/** How long the end of a run waits for the snapshot that keeps what it learned about refs. */
const KEEP_TIMEOUT = 2_000;
const HELP_TIMEOUT = 600_000;
/** How long an error about a closed page waits for the connection to drop, which tells a stopped browser from a closed tab. */
const BROWSER_GONE_WAIT = 500;
/** How often requestHelp() looks at the control file and its condition. */
const HELP_POLL = 1_000;
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));


/** One baton process: the connection, its pages, and the spaces this script holds. */
export class Run {
  /** @type {unknown} */
  #renderChecked;

  /**
   * `files` confines the files a script names (screenshots, saved downloads, uploads) to one directory,
   * for scripts that come from `baton mcp`; without it every such path must be absolute.
   * @param {Paths} paths @param {PwBrowser} browser @param {CDPSession} session @param {{ files?: string, notify?: (n: import("./notify.js").Notification) => void }} [options]
   */
  constructor(paths, browser, session, options = {}) {
    this.paths = paths;
    this.notify = options.notify ?? postNotification;
    this.files = options.files ? path.resolve(options.files) : null;
    this.browser = browser;
    this.context = browser.contexts()[0];
    this.session = session;
    this.nonce = randomUUID();
    this.boundary = randomBytes(8).toString("hex");
    /** @type {Map<string, { pw: PwPage, cdp: CDPSession }>} */
    this.byTarget = new Map();
    /** @type {WeakMap<PwPage, string>} */
    this.targetOf = new WeakMap();
    /** @type {WeakMap<PwPage, Page>} */
    this.ours = new WeakMap();
    /** @type {Map<number, TaskSpace>} */
    this.spaces = new Map();
    this.downloads = new Downloads(session, (file, what) => this.agentPath(file, what));
    /** @type {BatonError | undefined} */
    this.hardStop = undefined;
    this.browserClosed = false;
    this.showCursor = readOverlaySettings(paths).cursor;
    /** Set when the script failed or ran out of time: an action of it may still be on its way. */
    this.incomplete = false;
    /** @type {Promise<void>} */
    this.disconnected = new Promise((resolve) => browser.on("disconnected", () => ((this.browserClosed = true), resolve())));
    // Playwright dismisses any dialog nobody listens to. One context listener keeps the human's
    // dialogs open and routes ours to the page that raised them.
    this.context.on("dialog", (d) => {
      const pw = d.page();
      const page = pw && this.ours.get(pw);
      if (page) page._dialogOpened(d);
    });
  }

  /**
   * The file a script names for `what` (a screenshot, a saveAs, an upload). With a files directory a
   * name resolves inside it and anything outside is refused.
   * @param {unknown} file @param {string} what @returns {string}
   */
  agentPath(file, what) {
    if (typeof file !== "string" || !file) throw new Error(`${what} needs a file path`);
    if (!this.files) {
      if (!path.isAbsolute(file)) throw new Error(`${what} needs an absolute path`);
      return file;
    }
    const resolved = path.resolve(this.files, file);
    const rel = path.relative(this.files, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
      throw new Error(`${what} works only inside Baton's files folder ${this.files}; give a file name such as "report.csv"`);
    return resolved;
  }

  /**
   * Playwright pages carry no target id, so each page is asked once. A page created a moment ago may
   * not be attached yet, hence the wait.
   * @param {string} targetId @returns {Promise<{ pw: PwPage, cdp: CDPSession }>}
   */
  async attach(targetId) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      for (const pw of this.context.pages()) {
        if (this.byTarget.has(targetId)) break;
        // Another run's pages come and go, its render check page within 100 ms: one that closes while
        // it is looked up is not this one, and this one is looked up again on the next pass.
        if (!this.targetOf.has(pw)) await this.targetIdOf(pw).catch(() => {});
      }
      const hit = this.byTarget.get(targetId);
      if (hit) return hit;
      if (this.browserClosed) throw browserClosedError();
      if (Date.now() > deadline) throw new Error(`page target ${targetId} is not reachable`);
      await sleep(25);
    }
  }

  /** @param {PwPage} pw */
  async targetIdOf(pw) {
    const known = this.targetOf.get(pw);
    if (known) return known;
    const cdp = await this.context.newCDPSession(pw);
    const { targetInfo } = /** @type {any} */ (await cdp.send("Target.getTargetInfo").catch((e) => (cdp.detach().catch(() => {}), Promise.reject(e))));
    this.targetOf.set(pw, targetInfo.targetId);
    this.byTarget.set(targetInfo.targetId, { pw, cdp });
    return /** @type {string} */ (targetInfo.targetId);
  }

  /** Every page CDP-created by baton is its own background window, so the user's focus never moves. */
  async createWindow() {
    const { targetId } = /** @type {any} */ (
      await this.session.send("Target.createTarget", { url: "about:blank", newWindow: true, background: true, ...WINDOW })
    );
    return /** @type {string} */ (targetId);
  }

  async liveTargets() {
    const { targetInfos } = /** @type {any} */ (await this.session.send("Target.getTargets"));
    return /** @type {{ targetId: string, type: string, title: string, url: string }[]} */ (targetInfos).filter((t) => t.type === "page");
  }

  /**
   * By name: the idle space of that name this agent left open, so an agent that calls
   * `taskSpace("…")` on every `baton run` keeps one space instead of a new window each time;
   * otherwise a new space. By id: that space.
   * @param {string | number} nameOrId
   */
  async taskSpace(nameOrId) {
    if (typeof nameOrId === "string" && !/^\d+$/.test(nameOrId)) {
      const agent = detectAgent(process.env);
      const reused = await this.#reuse(nameOrId, agent);
      if (reused) return reused;
      const record = createSpace(this.paths, nameOrId, agent);
      const space = new TaskSpace(this, record, acquireLease(this.paths, record.id));
      this.spaces.set(record.id, space);
      await space.newPage();
      return space;
    }
    return this.#resume(Number(nameOrId), "resume");
  }

  /**
   * A space named exactly `name`, created by the same agent, that nobody is using: no run holds it,
   * the user has not taken it, it waits for no help, and its `p1` is still open, so a script written
   * for a new space works unchanged. The newest such space wins.
   * @param {string} name @param {string} agent
   */
  async #reuse(name, agent) {
    const named = listSpaces(this.paths).filter((r) => r.name === name && (r.agent ?? "Agent") === agent && !this.spaces.has(r.id));
    if (named.length === 0) return undefined;
    const live = new Set((await this.liveTargets()).map((t) => t.targetId));
    const idle = named
      .filter((r) => readControl(this.paths, r.id) === null && leaseHolder(this.paths, r.id) === undefined && r.pages.some((pg) => pg.label === "p1" && live.has(pg.targetId)))
      .sort((a, b) => b.id - a.id);
    for (const r of idle) {
      let lease;
      try {
        lease = acquireLease(this.paths, r.id);
      } catch (e) {
        if (e instanceof SpaceBusyError) continue;
        throw e;
      }
      const fresh = loadSpace(this.paths, r.id);
      if (fresh.state !== "live" || readControl(this.paths, r.id) !== null) {
        lease.release();
        continue;
      }
      const space = this.#adopt(fresh.record, lease, live);
      space._save();
      return space;
    }
    return undefined;
  }

  /** Holds a live space for this run. @param {SpaceRecord} record @param {Lock} lease @param {ReadonlySet<string>} live */
  #adopt(record, lease, live) {
    // A reason left by a run that ended while waiting for help is stale, because this run asked for nothing,
    // and so is the step a run was about to take before a take-over.
    const { helpReason: _stale, nextStep: _taken, kept: _kept, ...rest } = record;
    const space = new TaskSpace(this, reconcile(rest, live), lease);
    this.spaces.set(record.id, space);
    return space;
  }

  /** @param {number} id @param {"resume" | "takeOver"} mode */
  async #resume(id, mode) {
    const cached = this.spaces.get(id);
    if (cached) {
      if (mode === "takeOver") await cached._takeOver();
      else cached._assertControl();
      return cached;
    }
    const loaded = loadSpace(this.paths, id);
    const control = readControl(this.paths, id);
    if (loaded.state === "missing") throw new BatonError("not-found", `there is no task space ${id}; listTaskSpaces() shows the existing ones`);
    if (loaded.state === "finished") {
      if (control === "stopped") throw this._hardStop(controlStop(id, control));
      const why = loaded.finishedBy === "idle" ? ` (baton finished it after ${IDLE_FINISH_MINUTES} minutes without use)` : "";
      throw new Error(`task space ${id} is finished${why}; create a new one with taskSpace("<name>")`);
    }
    if (mode === "resume" && control === "user") throw this._hardStop(controlStop(id, control));
    const lease = acquireLease(this.paths, id);
    const fresh = loadSpace(this.paths, id);
    if (fresh.state !== "live") {
      lease.release();
      throw new Error(`task space ${id} was finished by another run`);
    }
    const live = new Set((await this.liveTargets()).map((t) => t.targetId));
    const space = this.#adopt(fresh.record, lease, live);
    if (mode === "takeOver") await space._takeOver();
    else {
      space._assertControl();
      space._save();
    }
    return space;
  }

  /** Remembered so a script that catches the hard stop still exits 5. @param {BatonError} e */
  _hardStop(e) {
    this.hardStop ??= e;
    return e;
  }

  /**
   * The hard stop a failed script should report instead of its own error: after "Stop" closes the
   * pages, the action in flight fails with a Playwright error, and the agent must see why.
   */
  controlError() {
    if (this.hardStop) return this.hardStop;
    for (const space of this.spaces.values()) {
      try {
        space._assertControl();
      } catch (e) {
        if (e instanceof BatonError) return e;
      }
    }
    return undefined;
  }

  /**
   * The error to report for `e` once the agent Chrome has gone away under the run: Playwright's
   * "Target page, context or browser has been closed" says nothing about what to do next. `baton stop`
   * closes the pages a moment before the connection drops, so a closed page waits briefly to see whether
   * the whole browser is going.
   * @param {unknown} e @param {string} [sent] the action whose input had already been sent
   */
  async _browserGone(e, sent) {
    if (e instanceof BatonError) return e;
    // A navigation into a browser that stopped rendering times out like a slow site. The same error
    // passes here once per layer it is rethrown through, so it is checked once.
    if (/** @type {any} */ (e)?.name === "TimeoutError" && e !== this.#renderChecked) {
      this.#renderChecked = e;
      if (!this.browserClosed && !(await renders((method, params) => this.session.send(/** @type {any} */ (method), params))).ok && !this.browserClosed)
        return notRendering(
          "although Chrome answers. The next baton run restarts Chrome; its pages close and task spaces keep their ids. " +
            (sent ? `${sent} was sent before this was found and may or may not have taken effect. ` : "") +
            "Run the script again",
        );
    }
    if (!this.browserClosed && /has been closed|Target closed/.test(String(/** @type {any} */ (e)?.message)))
      await Promise.race([this.disconnected, sleep(BROWSER_GONE_WAIT)]);
    return this.browserClosed ? browserClosedError(sent) : e;
  }

  /** @param {number} id */
  takeOver(id) {
    return this.#resume(id, "takeOver");
  }

  /** Pages are listed only while their tab still exists. */
  async listTaskSpaces() {
    const live = new Set((await this.liveTargets()).map((t) => t.targetId));
    return listSpaces(this.paths)
      .map((r) => reconcile(r, live))
      .map((r) => ({ id: r.id, name: r.name, ownership: ownershipOf(readControl(this.paths, r.id)), pages: r.pages.map((p) => p.label) }));
  }

  /** Releases leases and drops unsaved downloads. The connection stays for the caller to close. */
  async dispose() {
    for (const space of this.spaces.values()) await space._detachPages();
    // A space stopped after the script's last call is finished now, while this run still holds its lease.
    for (const space of this.spaces.values()) {
      if (!space._finished && readControl(this.paths, space.spaceId) === "stopped") space._stopped();
      space._release();
    }
    this.downloads.dropUnsaved();
  }
}

/**
 * The agent Chrome closed during the run: it crashed, or `baton stop` stopped it.
 * @param {string} [sent] the action whose input had already been sent when it closed
 */
export function browserClosedError(sent) {
  return new BatonError(
    "browser-closed",
    "the agent browser closed during this run (it crashed or was stopped). The next baton run starts it again. " +
      "Task spaces keep their ids, but their pages closed: resume the space by id and open a page with task.newPage(). " +
      (sent ? `${sent} was sent to the page before it closed and may or may not have taken effect. ` : "") +
      "Check the site's state before repeating any action that may have taken effect, and never repeat a submit, an order or a payment without checking",
  );
}

/** @param {import("./store.js").Control} control */
const ownershipOf = (control) => (control === null ? "agent" : "user");

/** The error an agent sees when the user has taken over or stopped its space. @param {number} id @param {"user" | "stopped"} control */
export function controlStop(id, control) {
  return control === "user"
    ? new BatonError(
        "user-control",
        `the user has taken control of task space ${id}. This is a hard stop: do not retry and do not take control back. ` +
          `Tell the user you are waiting and offer "Continue" or "Finish task". Only after the user says to continue, call takeOverTaskSpace(${id})`,
      )
    : new BatonError(
        "stopped",
        `the user stopped the task in task space ${id}. This is a hard stop: do not retry, do not take the space back and do not start a new space for this task. ` +
          `Report what you did and end`,
      );
}

export class TaskSpace {
  /** Names in use by this run, by page label; see _using. @type {Map<string, Set<string>>} */
  #inUse = new Map();
  #run;
  #record;
  /** @type {Lock | undefined} */
  #lease;
  #finished = false;
  /** @type {number | undefined} */
  #timelineLength;
  /** @type {Page | UnmanagedTab | undefined} */
  #userPage;
  /** @type {Map<string, Page>} */
  #pages = new Map();

  /** @param {Run} run @param {SpaceRecord} record @param {Lock} lease */
  constructor(run, record, lease) {
    this.#run = run;
    this.#record = record;
    this.#lease = lease;
    for (const rec of record.pages) this.#pageFor(rec);
  }

  get spaceId() {
    return this.#record.id;
  }
  get name() {
    return this.#record.name;
  }
  get ownership() {
    return ownershipOf(readControl(this.#run.paths, this.spaceId));
  }

  /** @param {string} label @returns {Page} */
  page(label) {
    this._assertControl();
    const rec = this.#record.pages.find((p) => p.label === label);
    if (!rec) {
      const labels = this.#record.pages.map((p) => p.label).join(", ") || "none";
      throw new Error(`task space ${this.spaceId} has no page "${label}" (pages: ${labels}); use task.newPage() for another page`);
    }
    return this.#pageFor(rec);
  }

  /**
   * Every page of a held space is bound at once, not on first use, so a dialog on a page the script
   * never touches is still routed to baton instead of Chrome's own dialog (see DIALOG_SHIM).
   * @param {PageRecord} rec
   */
  #pageFor(rec) {
    let page = this.#pages.get(rec.label);
    if (!page) {
      page = new Page(this.#run, this, rec.label, rec.targetId, rec.origin);
      this.#pages.set(rec.label, page);
      page._bindSoon();
    }
    return page;
  }

  /**
   * A dialog the script left open would block the page after the run, so it is dismissed and reported,
   * and each page learns that no run answers its dialogs any more.
   */
  async _detachPages() {
    if (!this.#finished && this.ownership === "user") await this.#handPagesTo("user");
    await Promise.all([...this.#pages.values()].map((page) => page._detach()));
  }

  /** The tab the user had selected when this space was taken over; adopt it if it is unmanaged. */
  userPage() {
    return this.#userPage ?? this.page(this.#record.pages[0]?.label ?? "p1");
  }

  async pages() {
    return this.#record.pages.map((r) => this.#pageFor(r));
  }

  /** Every tab in this space's windows, managed or not. */
  async tabs() {
    const windowOf = async (/** @type {string} */ targetId) =>
      /** @type {any} */ (await this.#run.session.send("Browser.getWindowForTarget", { targetId }).catch(() => ({}))).windowId;
    const ours = new Set(await Promise.all(this.#record.pages.map((p) => windowOf(p.targetId))));
    const out = [];
    for (const t of await this.#run.liveTargets()) {
      if (!ours.has(await windowOf(t.targetId))) continue;
      const rec = this.#record.pages.find((p) => p.targetId === t.targetId);
      const { pw } = await this.#run.attach(t.targetId);
      const active = await pw.evaluate(() => document.visibilityState === "visible").catch(() => false);
      out.push({
        label: rec?.label,
        page: rec ? this.#pageFor(rec) : /** @type {UnmanagedTab} */ ({ kind: "unmanaged", targetId: t.targetId, title: t.title, url: t.url }),
        targetId: t.targetId,
        title: t.title,
        url: t.url,
        active,
        openedBy: rec?.origin ?? "unknown",
      });
    }
    return out;
  }

  async newPage() {
    this._assertControl();
    const targetId = await this.#run.createWindow();
    return this.#add(targetId, "agent");
  }

  /** @param {string} targetId @param {PageRecord["origin"]} origin @param {string} [as] */
  #add(targetId, origin, as) {
    const existing = this.#record.pages.find((p) => p.targetId === targetId);
    if (existing) return this.#pageFor(existing);
    const label = as ?? `p${this.#record.nextLabel}`;
    /** @type {PageRecord} */
    const rec = { label, targetId, origin };
    this.#record = { ...this.#record, nextLabel: this.#record.nextLabel + (as ? 0 : 1), pages: [...this.#record.pages, rec] };
    this._save();
    return this.#pageFor(rec);
  }

  /** @param {PwPage} pw */
  async _addPopup(pw) {
    return this.#add(await this.#run.targetIdOf(pw), "popup");
  }

  /** @param {UnmanagedTab | Page} tab @param {{ as?: string }} [options] */
  async adopt(tab, options = {}) {
    this._assertControl();
    if (tab instanceof Page) return tab;
    if (options.as !== undefined && (/^p\d+$/.test(options.as) || this.#record.pages.some((p) => p.label === options.as)))
      throw new Error(`label "${options.as}" is taken or reserved; omit { as } to get the next p-label`);
    return this.#add(tab.targetId, "adopted", options.as);
  }

  /** Forgets a page without closing it; it goes back to the user. @param {string} label */
  async release(label) {
    this._assertControl();
    await this.page(label)._handTo("user");
    this._forget(label);
  }

  /** @param {string} label */
  _forget(label) {
    this.#record = { ...this.#record, pages: this.#record.pages.filter((p) => p.label !== label) };
    this.#pages.delete(label);
    this._save();
    removeBaseline(this.#run.paths, this.spaceId, label);
  }

  /** @param {string} label */
  _hasBaseline(label) {
    return hasBaseline(this.#run.paths, this.spaceId, label);
  }

  /** @param {string} label */
  _baseline(label) {
    return readBaseline(this.#run.paths, this.spaceId, label);
  }

  /** @param {string} label @param {import("./delta.js").Baseline} baseline */
  _setBaseline(label, baseline) {
    if (!this.#finished) writeBaseline(this.#run.paths, this.spaceId, label, baseline);
  }

  /** @param {string} label @param {RefTable} refs */
  _setRefs(label, refs) {
    this.#record = { ...this.#record, pages: this.#record.pages.map((p) => (p.label === label ? { ...p, refs } : p)) };
    this._save();
  }

  /** @param {string} label */
  _refs(label) {
    return this.#record.pages.find((p) => p.label === label)?.refs;
  }

  /**
   * Gives the space to the user. Only `{ raise: true }` brings a window forward: it is the one call in
   * baton allowed to change macOS focus, and only because the agent asked.
   * @param {{ raise?: boolean, message?: string }} [options]
   */
  async handOff(options = {}) {
    this._assertControl();
    this.#setHelp(undefined);
    writeControl(this.#run.paths, this.spaceId, "user");
    await this.#handPagesTo("user");
    const first = this.#record.pages[0];
    if (options.raise && first) {
      await raiseAgentChrome(this.#run.paths, () => this.#run.session.send("Target.activateTarget", { targetId: first.targetId }));
    }
    console.log(`[baton] task space ${this.spaceId} handed to the user${options.message ? `: ${options.message}` : ""}`);
  }

  /**
   * Asks the user to do one step the agent must not (a one-time code, a captcha, a password) and
   * waits. Meanwhile the space is the user's, exactly as after a take-over, and `baton status` shows `reason`.
   * Resumes with `{ resumed: "user" }` when the user gives the space back, or `{ resumed: "condition" }`
   * when `until` is met on any of the space's pages: `{ url }` (a string the URL contains, or a RegExp)
   * or `{ selector }` (a visible element). Stop ends the wait with the stopped hard stop; after
   * `timeout` ms it throws `help-timeout` and the space stays the user's.
   * @param {string} reason @param {{ until?: HelpCondition, timeout?: number }} [options]
   * @returns {Promise<{ resumed: "user" | "condition" }>}
   */
  async requestHelp(reason, options = {}) {
    const { until, timeout = HELP_TIMEOUT } = options;
    if (typeof reason !== "string" || !reason.trim()) throw new Error('requestHelp(reason) needs a reason the user will read, e.g. "Enter the code sent to your phone"');
    if (until !== undefined && !isHelpCondition(until)) throw new Error("requestHelp until is { url: string | RegExp } or { selector: string }");
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("requestHelp timeout is a number of milliseconds");
    this._assertControl();
    const deadline = Date.now() + timeout;
    this.#setHelp(reason);
    writeControl(this.#run.paths, this.spaceId, "user");
    await this.#handPagesTo("user");
    const first = this.#record.pages[0];
    const url = first ? await this.#pageFor(first)._url().catch(() => undefined) : undefined;
    this.#run.notify(helpNotification({ reason, url, agent: this.#record.agent ?? "Agent", spaceId: this.spaceId }));
    for (;;) {
      await sleep(HELP_POLL);
      let control = readControl(this.#run.paths, this.spaceId);
      if (control === null) return this.#resumed("user");
      if (control === "user" && until && (await this.#met(until))) {
        control = clearUserControl(this.#run.paths, this.spaceId);
        if (control === null) return this.#resumed("condition");
      }
      if (control === "stopped") {
        this._stopped();
        throw this.#run._hardStop(controlStop(this.spaceId, "stopped"));
      }
      if (Date.now() >= deadline)
        throw new BatonError(
          "help-timeout",
          `the user did not finish "${reason}" in task space ${this.spaceId} within ${Math.round(timeout / 1000)} s. The space stays with the user. ` +
            `Tell them what you are waiting for, and call takeOverTaskSpace(${this.spaceId}) only after they say to continue`,
        );
    }
  }

  /** @param {"user" | "condition"} how */
  async #resumed(how) {
    this.#setHelp(undefined);
    await this.#handPagesTo("agent");
    return { resumed: how };
  }

  /** @param {"user" | "agent"} holder */
  async #handPagesTo(holder) {
    await Promise.all([...this.#pages.values()].map((page) => page._handTo(holder)));
  }

  /** @param {unknown} e the error the step failed with @param {string} text */
  _noteBlocked(e, text) {
    if (!(e instanceof BatonError) || e.code !== "user-control" || this.#finished) return;
    this.#record = { ...this.#record, nextStep: { text, at: new Date().toISOString() } };
    try {
      this._save();
    } catch {
      // Only for display: the hard stop is what the agent must see.
    }
  }

  /** @param {string | undefined} reason */
  #setHelp(reason) {
    const { helpReason: _old, ...rest } = this.#record;
    this.#record = reason === undefined ? rest : { ...rest, helpReason: reason };
    this._save();
  }

  /** Whether any page of the space meets the condition. A page the user closed meets nothing. @param {HelpCondition} until */
  async #met(until) {
    for (const rec of this.#record.pages) {
      const page = this.#pageFor(rec);
      const hit = await ("url" in until ? page._urlMatches(until.url) : page._shows(until.selector)).catch(() => false);
      if (hit) return true;
    }
    return false;
  }

  async _takeOver() {
    if (this.#finished) throw new Error(`task space ${this.spaceId} is finished`);
    clearUserControl(this.#run.paths, this.spaceId);
    this._assertControl();
    this.#setHelp(undefined);
    await this.#handPagesTo("agent");
    const tabs = await this.tabs();
    this.#userPage = tabs.find((t) => t.active)?.page ?? tabs[0]?.page;
  }

  /**
   * Closes agent and popup pages not in keep and releases adopted ones. With nothing kept the space
   * is finished for good; otherwise it stays, owned by the user. Idempotent.
   * @param {{ keep?: string[] }} [options]
   */
  async finish(options = {}) {
    if (this.#finished) return;
    this._assertControl();
    const keep = new Set(options.keep ?? []);
    // What this run learned about a kept page's refs is saved before the record stops being written.
    for (const label of keep) {
      const page = this.page(label);
      await page._keepRefs();
      await page._handTo("user");
    }
    for (const rec of this.#record.pages) {
      if (keep.has(rec.label)) continue;
      if (rec.origin !== "adopted") await this.#run.session.send("Target.closeTarget", { targetId: rec.targetId }).catch(() => {});
    }
    const kept = this.#record.pages.filter((p) => keep.has(p.label));
    if (kept.length === 0) finishSpace(this.#run.paths, this.spaceId);
    else {
      this.#record = { ...this.#record, pages: kept, kept: true };
      this._save();
      writeControl(this.#run.paths, this.spaceId, "user");
    }
    this.#finished = true;
    this._release();
  }

  /** Browser-level CDP (Target.*, Browser.*). @param {string} method @param {object} [params] */
  async cdp(method, params) {
    return this.#run.session.send(/** @type {any} */ (method), /** @type {any} */ (params));
  }

  /**
   * Read before every call that drives a page. A stopped space is finished here, by the run that
   * holds its lease, so the record keeps a single writer; `baton space stop` has already closed the pages.
   */
  _assertControl() {
    if (this.#finished) throw new Error(`task space ${this.spaceId} is finished`);
    const control = readControl(this.#run.paths, this.spaceId);
    if (control === null) return;
    if (control === "stopped") this._stopped();
    throw this.#run._hardStop(controlStop(this.spaceId, control));
  }

  _stopped() {
    finishSpace(this.#run.paths, this.spaceId);
    this.#finished = true;
    this._release();
  }

  get _finished() {
    return this.#finished;
  }

  _save() {
    if (this.#finished) return;
    const pages = this.#record.pages.map((p) => {
      const using = this.#inUse.get(p.label);
      if (!p.refs || !using?.size) return p;
      return { ...p, refs: { ...p.refs, refs: Object.fromEntries(Object.entries(p.refs.refs).filter(([name]) => !using.has(name))) } };
    });
    saveSpace(this.#run.paths, { ...this.#record, pages });
  }

  /**
   * A name a run of this page is using stays out of the record on disk until the run writes what
   * became of its element (_setRefs after _settled), so a run that dies or is cut off mid-action
   * leaves it stale rather than to a descriptor. @param {string} label @param {string} name
   */
  _using(label, name) {
    let names = this.#inUse.get(label);
    if (!names) this.#inUse.set(label, (names = new Set()));
    if (names.has(name)) return;
    names.add(name);
    try {
      this._save();
    } catch (e) {
      // Still on disk, so a retry must write again before its action is sent.
      names.delete(name);
      throw e;
    }
  }

  /** The table about to be written says what became of these names, or of every name in use. @param {string} label @param {Iterable<string>} [names] */
  _settled(label, names) {
    if (!names) this.#inUse.delete(label);
    else for (const name of names) this.#inUse.get(label)?.delete(name);
  }

  _stepNumber() {
    try {
      this.#timelineLength ??= readActions(this.#run.paths, this.spaceId).length;
    } catch {
      return null;
    }
    return this.#timelineLength < MAX_ACTIONS ? this.#timelineLength + 1 : null;
  }

  /** @param {ActionLine} line */
  _log(line) {
    if (this.#finished) return;
    try {
      appendAction(this.#run.paths, this.spaceId, line);
      if (this.#timelineLength !== undefined) this.#timelineLength = Math.min(this.#timelineLength + 1, MAX_ACTIONS);
    } catch {
      // The timeline is for display; failing to write it must not fail the agent's action.
    }
  }

  _release() {
    this.#lease?.release();
    this.#lease = undefined;
  }
}

export class Page {
  #run;
  #space;
  /** @type {Promise<Bound> | undefined} */
  #bound;
  /** @type {{ dialog: PwDialog, info: DialogInfo } | undefined} */
  #dialog;
  /** @type {((d: DialogInfo) => void)[]} */
  #dialogWaiters = [];
  /**
   * The "Leave site?" the user's own leaving raised while they held the space. However it was answered,
   * Playwright still waits for the navigation it announced until its own dialog is dismissed.
   * @type {PwDialog | undefined}
   */
  #userLeave;
  /** @type {{ label: string, targetId: string }[]} */
  #popups = [];
  /**
   * The names this run used since the table was last written, with Playwright's ref for each element,
   * which is the element itself while the main frame's document, and an iframe's (`doc`), stay the
   * same. The next snapshot, or the end of the run, carries their names by it or drops them.
   * @type {Map<string, { pw: string, loaderId: string, doc?: string }>}
   */
  #resolved = new Map();
  /** Each frame's iframe element ("" for the main frame) and document as of this process's last snapshot of the page, by ref prefix. @type {Map<string, { iframe: string, doc: string }>} */
  #frames = new Map();
  /** @type {import("./inspect.js").Emulation} */
  #emulation = NO_EMULATION;
  /** @type {Promise<import("playwright-core").Disposable | undefined> | undefined} */
  #unloadShim;

  /** @param {Run} run @param {TaskSpace} space @param {string} label @param {string} targetId @param {PageRecord["origin"]} origin */
  constructor(run, space, label, targetId, origin) {
    this.#run = run;
    this.#space = space;
    this.label = label;
    this.targetId = targetId;
    this.spaceId = space.spaceId;
    this.openedBy = origin;
    this.mouse = new Mouse(this, () => this.#pw());
    this.keyboard = new Keyboard(this, () => this.#pw());
  }

  /** Binds lazily: the target is looked up on first use, and our per-page policies are installed once. */
  #bind() {
    this.#bound ??= (async () => {
      const b = await this.#run.attach(this.targetId);
      this.#run.ours.set(b.pw, this);
      b.pw.setDefaultTimeout(ACTION_TIMEOUT);
      b.pw.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT);
      // Background windows are unfocused; emulate focus for our pages only (the human's tabs are left alone).
      await b.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      b.cdp.on("Fetch.requestPaused", (/** @type {any} */ e) => this.#shimDialog(b.cdp, e));
      await b.cdp.send("Fetch.enable", { patterns: [{ urlPattern: `${DIALOG_URL}*`, requestStage: "Request" }] });
      // Scripts for new documents take effect only while this session has the Page domain on.
      await b.cdp.send("Page.enable");
      await b.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: DIALOG_SHIM, runImmediately: true });
      b.pw.on("popup", (popup) => {
        this.#space._addPopup(popup).then((p) => this.#popups.push({ label: p.label, targetId: p.targetId }), () => {});
      });
      // Runtime and Log replay what the page logged before this session, stamped earlier than boundAt.
      const consoleLog = new ConsoleLog(Date.now());
      const networkLog = new NetworkLog();
      const inflight = new Inflight();
      const next = new NextDocument(this.targetId);
      for (const m of CONSOLE_EVENTS) b.cdp.on(/** @type {any} */ (m), (/** @type {any} */ e) => consoleLog.onEvent(m, e));
      for (const m of NETWORK_EVENTS)
        b.cdp.on(/** @type {any} */ (m), (/** @type {any} */ e) => {
          networkLog.onEvent(m, e);
          inflight.onEvent(m, e, Date.now());
          next.onEvent(m, e, Date.now());
        });
      b.cdp.on("Page.frameStartedNavigating", (e) => next.onEvent("Page.frameStartedNavigating", e, Date.now()));
      b.cdp.on("Page.frameDetached", (e) => inflight.onEvent("Page.frameDetached", e, Date.now()));
      // A dialog the user answered, or the run dismissed on taking the space back, is no longer open.
      b.cdp.on("Page.javascriptDialogClosed", () => (this.#dialog = undefined));
      b.cdp.on("Page.frameNavigated", (/** @type {{ frame: { parentId?: string } }} */ e) => {
        next.onEvent("Page.frameNavigated", e, Date.now());
        if (!e.frame.parentId) this.#userLeave = undefined;
      });
      b.pw.evaluate(setOverlayAttr, [OVERLAY_ATTR.run, "1"]).catch(() => {});
      const quiet = this.openedBy !== "adopted" && this.#space.ownership === "agent";
      if (quiet) await this.#addUnloadShim(b);
      await Promise.all([
        quiet && inCurrentDocuments(b, UNLOAD_SHIM),
        b.cdp.send("Runtime.enable"),
        b.cdp.send("Log.enable"),
        b.cdp.send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 }),
        b.cdp.send("Performance.enable"),
      ]);
      return { ...b, consoleLog, networkLog, inflight, next };
    })();
    return this.#bound;
  }

  /** Starts binding without waiting; a failure shows up again at first use. */
  _bindSoon() {
    this.#bind().catch(() => {});
  }

  /**
   * A dialog the page raised through DIALOG_SHIM: its request waits, and the page with it, until the
   * agent accepts or dismisses. It looks to the rest of the run like Playwright's dialog.
   * @param {CDPSession} cdp @param {{ requestId: string, request: { url: string, postData?: string } }} e
   */
  #shimDialog(cdp, e) {
    if (readControl(this.#run.paths, this.spaceId) === "user") {
      cdp.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {});
      return;
    }
    const ask = parseDialogRequest(e.request.postData);
    const answer = (/** @type {{ accept: boolean, text?: string }} */ a) => cdp.send("Fetch.fulfillRequest", dialogFulfill(e.requestId, a)).then(() => {});
    this._dialogOpened(
      /** @type {any} */ ({
        type: () => ask.type,
        message: () => ask.message,
        defaultValue: () => ask.defaultValue,
        accept: (/** @type {string | undefined} */ text) => answer({ accept: true, text }),
        dismiss: () => answer({ accept: false }),
      }),
    );
  }

  async _detach() {
    await this._dismissLeftover();
    const bound = await this.#bound?.catch(() => undefined);
    // A page loading its next document answers none of these until it arrives.
    if (!bound || bound.next.loading) return;
    await this._keepRefs();
    await withTimeout(bound.cdp.send("Runtime.evaluate", { expression: DIALOG_DETACH }), VIEW_TIMEOUT, "answer from the page").catch(() => {});
    await this._setOverlayAttr(OVERLAY_ATTR.run, null);
  }

  /** Leaving the page asks "Leave site?" while the user holds it, and never while the agent does. @param {"user" | "agent"} holder */
  async _handTo(holder) {
    if (this.openedBy === "adopted") return;
    const bound = await this.#bind().catch(() => undefined);
    if (!bound || bound.pw.isClosed()) return;
    if (holder === "user") {
      const shim = this.#unloadShim;
      this.#unloadShim = undefined;
      await withTimeout(Promise.resolve(shim).then((d) => d?.dispose()), VIEW_TIMEOUT, "init script").catch(() => {});
      await inCurrentDocuments(bound, UNLOAD_RESTORE);
      return;
    }
    // A dialog the user left open, such as "Leave site?" on their unsaved input, would hold the page
    // and every later run; Stay keeps their input on the page.
    const leave = this.#userLeave ?? (this.#dialog?.info.type === "beforeunload" ? this.#dialog.dialog : undefined);
    this.#userLeave = undefined;
    if (leave && this.#dialog?.dialog === leave) this.#dialog = undefined;
    const stay = leave ? leave.dismiss() : bound.cdp.send("Page.handleJavaScriptDialog", { accept: false });
    const stayed = await withTimeout(stay, VIEW_TIMEOUT, "dialog").then(() => true, () => false);
    if (stayed) console.log(`[baton] page ${this.label} still showed a dialog from the user; baton dismissed it`);
    if (!this.#unloadShim) await this.#addUnloadShim(bound);
    await inCurrentDocuments(bound, UNLOAD_SHIM);
  }

  /**
   * Playwright's init scripts reach out-of-process iframes too, which this page's session does not.
   * One the page is too slow to take is still disposed when it lands. @param {{ pw: PwPage }} b
   */
  async #addUnloadShim(b) {
    this.#unloadShim = b.pw.addInitScript({ content: UNLOAD_SHIM }).catch(() => undefined);
    await withTimeout(this.#unloadShim, VIEW_TIMEOUT, "init script").catch(() => {});
  }

  /**
   * What this run learned about the refs it used, kept in the table for the next run: each used name
   * follows its element or is dropped (refs.js keepResolved), so the next run, matching by descriptor,
   * cannot take the look-alike now in its place (the next item's Delete after this run deleted one) for
   * it. A page that moved to another document is left alone: its table already makes every ref stale.
   * When the hidden snapshot fails or runs out of time, every used name is dropped instead: stale,
   * never a descriptor match the run could have ruled out.
   */
  async _keepRefs() {
    if (this.#resolved.size === 0) return;
    const bound = await this.#bound?.catch(() => undefined);
    if (!bound) return;
    const run = { over: false };
    try {
      if (this.#run.incomplete) throw new Error("the script did not finish");
      await withTimeout(this.#keep(bound.pw, run), KEEP_TIMEOUT, "snapshot");
    } catch {
      // Every name it used goes, without a snapshot. If even that write fails, they stay off the disk.
      run.over = true;
      const table = this.#space._refs(this.label);
      const used = [...this.#resolved.keys()];
      try {
        if (table) {
          const next = keepResolved(table, [], new Map(used.map((name) => [name, null])));
          this.#space._settled(this.label, used);
          this.#space._setRefs(this.label, next);
        }
      } catch {}
    } finally {
      this.#resolved.clear();
    }
  }

  /** @param {PwPage} pw @param {{ over: boolean }} run set once _keepRefs stopped waiting, so a late result is not saved */
  async #keep(pw, run) {
    const table = this.#space._refs(this.label);
    const before = await this.#state(pw);
    if (!table || before.loaderId !== table.loaderId) return;
    const used = [...this.#resolved].filter(([, r]) => r.loaderId === before.loaderId);
    const docs = await this.#frameDocs(pw);
    const yaml = await pw.ariaSnapshot({ mode: "ai" });
    if ((await this.#loaderId()) !== before.loaderId) return;
    const frames = await this.#readFrames(pw, yaml, docs);
    const now = new Map(used.map(([name, r]) => [name, sameFrameDoc(r, frames) ? r.pw : null]));
    const next = keepResolved(table, parseSnapshot(yaml), now);
    // A snapshot the script took meanwhile wrote a newer table; this one would set it back.
    if (run.over || this.#space._refs(this.label) !== table) return;
    // Names a script still running resolved after `used` was read stay in use, so off the disk.
    this.#space._settled(this.label, now.keys());
    this.#space._setRefs(this.label, next);
  }

  /** The document each iframe shows, by Playwright frame, read just before a snapshot. @param {PwPage} pw @returns {Promise<Map<PwFrame, string>>} */
  async #frameDocs(pw) {
    /** @type {Map<PwFrame, string>} */
    const docs = new Map();
    await Promise.all(
      pw.frames().filter((f) => f !== pw.mainFrame()).map(async (f) => {
        const doc = await frameDoc(f);
        if (doc !== undefined) docs.set(f, doc);
      }),
    );
    return docs;
  }

  /**
   * Each frame's document for the snapshot just taken, by ref prefix: an iframe's time origin, which a
   * new document in the frame changes, and the main frame's loaderId. An iframe is left out, so its
   * refs are not trusted, when baton cannot read it or when it shows another document than just before
   * the snapshot (`docs`): the snapshot may hold the old document's refs.
   * @param {PwPage} pw @param {string} yaml @param {Map<PwFrame, string>} docs @returns {Promise<Record<string, string>>}
   */
  async #readFrames(pw, yaml, docs) {
    /** @type {Map<string, { iframe: string, doc: string }>} */
    const frames = new Map();
    await Promise.all(
      [...framesOf(yaml)].map(async ([prefix, iframe]) => {
        if (iframe === "") return frames.set(prefix, { iframe, doc: `main ${await this.#loaderId()}` });
        const frame = await this.#frameOf(pw, iframe);
        const doc = frame && (await frameDoc(frame));
        if (frame && doc !== undefined && docs.get(frame) === doc) frames.set(prefix, { iframe, doc });
      }),
    );
    this.#frames = frames;
    return Object.fromEntries([...frames].map(([prefix, f]) => [prefix, f.doc]));
  }

  /** The frame an iframe element shows, without waiting for one. @param {PwPage} pw @param {string} iframe its Playwright ref */
  async #frameOf(pw, iframe) {
    // elementHandles has no timeout of its own, and a page blocked by a dialog never answers it.
    const query = pw.locator(`aria-ref=${iframe}`).elementHandles();
    const [handle, ...rest] = await withTimeout(query, VIEW_TIMEOUT, "frame").catch(() => {
      query.then((late) => late.forEach((h) => h.dispose().catch(() => {})), () => {});
      return [];
    });
    for (const h of rest) h.dispose().catch(() => {});
    if (!handle) return null;
    try {
      return await withTimeout(handle.contentFrame(), VIEW_TIMEOUT, "frame");
    } catch {
      return null;
    } finally {
      handle.dispose().catch(() => {});
    }
  }

  /** The document the frame of `prefix` shows now, if this process's last snapshot saw that frame. @param {PwPage} pw @param {string} prefix */
  async #docNow(pw, prefix) {
    const f = this.#frames.get(prefix);
    if (!f) return undefined;
    if (f.iframe === "") return `main ${await this.#loaderId()}`;
    const frame = await this.#frameOf(pw, f.iframe);
    return frame ? frameDoc(frame) : undefined;
  }

  /** The names this run used in this document, by Playwright's ref. @param {string} loaderId @param {Record<string, string>} frames */
  #sameDocument(loaderId, frames) {
    return new Map([...this.#resolved].filter(([, r]) => r.loaderId === loaderId && sameFrameDoc(r, frames)).map(([name, r]) => [name, r.pw]));
  }

  async _dismissLeftover() {
    if (!this.#dialog) return;
    const { dialog, info } = this.#dialog;
    this.#dialog = undefined;
    await dialog.dismiss().catch(() => {});
    console.log(`[baton] page ${this.label} still had ${info.type === "alert" ? "an" : "a"} ${info.type} dialog open when the script ended; baton dismissed it`);
  }

  /** @param {unknown} [wait] @returns {Promise<PwPage>} */
  async #pw(wait) {
    const limit = loadingLimit(wait, ACTION_TIMEOUT);
    for (;;) {
      const { pw, next } = await this.#boundWhileLoading();
      const loading = next.loading;
      if (!loading) return pw;
      if (Date.now() - loading.since >= limit) throw stillLoading(this.label, loading);
      await sleep(LOADING_POLL);
    }
  }

  async #boundWhileLoading() {
    this.#space._assertControl();
    if (this.#run.browserClosed) throw browserClosedError();
    return this.#bind();
  }

  /** @param {PwDialog} d */
  _dialogOpened(d) {
    if (this.#space.ownership === "user") {
      if (d.type() === "beforeunload") this.#userLeave = d;
      return;
    }
    const info = { type: d.type(), message: d.message() };
    this.#dialog = { dialog: d, info };
    for (const w of this.#dialogWaiters.splice(0)) w(info);
  }

  /**
   * Runs one page-driving call and appends it to the space's timeline, whatever the outcome. Callers
   * check control first, so a hard stop is never logged as an action. `op` may set the line's receipt
   * and cursor.
   * @template T @param {Logged} log @param {(line: ActionLine) => Promise<T>} op @returns {Promise<T>}
   */
  async _logged(log, op) {
    /** @type {ActionLine} */
    const line = { t: new Date().toISOString(), page: this.label, action: log.action, label: log.label ?? null, target: log.target, outcome: "ok", receipt: null, cursor: null };
    try {
      return await op(line);
    } catch (e) {
      const err = await this.#run._browserGone(e);
      line.outcome = outcomeOf(err);
      throw err;
    } finally {
      this.#space._log(line);
    }
  }

  /** What the overlay calls the element a selector names. @param {string} selector */
  #readable(selector) {
    const refs = this.#space._refs(this.label)?.refs;
    return readableTarget(selector, (ref) => refs?.[ref]);
  }

  /**
   * A selector for the timeline; a ref also gets its element's role and name from the ref table.
   * @param {string} selector
   */
  #describe(selector) {
    const ref = soleRef(parseSelector(selector));
    const entry = ref ? this.#space._refs(this.label)?.refs[ref] : undefined;
    const text = entry ? `${selector} ${entry.role}${entry.name ? ` "${entry.name}"` : ""}` : selector;
    return text.length > 120 ? `${text.slice(0, 119)}…` : text;
  }

  /**
   * Runs an action and reports what it caused. Before `send` starts, a failure means the page is as
   * it was. From then on the page may have acted, so for an action with `effect` any failure (a
   * timeout, the page closing, the page not answering the receipt's read) is an effect-unknown error.
   * A dialog blocks the page, so an action that raises one returns as soon as it opens, with the
   * dialog in the receipt. With `react`, the receipt waits for the page to settle (settle.js), so the
   * agent's next call sees the panel or the search results the action brought, without a sleep.
   * @param {Action} action @param {boolean} [react] @returns {Promise<Receipt>}
   */
  _receipt(action, react = false) {
    return this._logged(action.log, async (line) => {
      const receipt = await this.#receipt(action, react, line);
      line.receipt = loggedReceipt(receipt);
      return receipt;
    });
  }

  /** @param {Action} action @param {boolean} react @param {ActionLine} line @returns {Promise<Receipt>} */
  async #receipt(action, react, line) {
    this.#popups = [];
    if (this.#dialog) throw new Error(`page ${this.label} has an open ${this.#dialog.info.type} dialog ("${this.#dialog.info.message}"); call acceptDialog() or dismissDialog() first`);
    // Raw mouse input at a point under the overlay's bar would press its buttons, so the bar lets it
    // through; the reads before and after carry the switch, so it costs no call of its own. A locator
    // action needs none: the buttons take only a person's pointer (overlay-page.js).
    const { next } = await this.#bind();
    const loadingBefore = next.loading !== undefined;
    const before = await (loadingBefore ? this.#recorded() : this.#view(action.raw ? "set" : undefined)).catch(() => undefined);
    let through = action.raw === true && !loadingBefore && before !== undefined;
    await action.ready?.();
    const marked = action.mark?.();
    const [cursor, reacts] = await Promise.all([action.point?.().catch(() => null), action.reacts ? action.reacts().catch(() => react) : react, action.ready && marked]);
    line.cursor = cursor ?? null;
    if (cursor && this.#run.showCursor) void this._setOverlayAttr(OVERLAY_ATTR.point, `${cursor.x} ${cursor.y} ${Date.now()}`);
    /** @type {() => void} */
    let opened = () => {};
    const dialogOpened = new Promise((res) => (opened = () => res(undefined)));
    this.#dialogWaiters.push(opened);
    const startedAt = Date.now();
    try {
      const sent = action.send();
      sent.catch(() => {});
      const result = await Promise.race([sent, dialogOpened]);
      await new Promise((r) => setImmediate(r));
      /** @type {Receipt} */
      const receipt = { popups: [] };
      if (result === LOADING) return { popups: [...this.#popups], ...(next.loading && { loading: next.loading.url }) };
      // A JS dialog blocks the page, so the page cannot be asked anything until it is closed.
      if (!this.#dialog && before && reacts) {
        const settled = await Promise.race([this.#settle(startedAt), dialogOpened]);
        if (settled) receipt.settled = settled;
      }
      receipt.popups = [...this.#popups];
      const dialog = /** @type {{ info: DialogInfo } | undefined} */ (this.#dialog);
      if (dialog) receipt.dialog = dialog.info;
      else if (next.loading) receipt.loading = next.loading.url;
      else if (before) {
        const after = await this.#view(through ? "clear" : undefined).catch((e) => (action.effect ? Promise.reject(e) : undefined));
        if (after) through = false;
        Object.assign(receipt, pageChanges(before, after));
        if (loadingBefore) delete receipt.dialogs;
      }
      return receipt;
    } catch (e) {
      const gone = await this.#run._browserGone(e, action.effect ? action.name : undefined);
      if (gone !== e) throw gone;
      const loading = next.loading;
      const sentInputStartedLoad = action.effect && loading !== undefined && loading.since >= startedAt && !(e instanceof BatonError);
      if (sentInputStartedLoad) return { popups: [...this.#popups], loading: loading.url };
      throw action.effect && !(e instanceof BatonError) ? effectUnknown(action.name, this.label, e) : e;
    } finally {
      this.#dialogWaiters = this.#dialogWaiters.filter((w) => w !== opened);
      // A page showing a dialog answers nothing until it closes: the clear is sent and lands then.
      if (through && this.#dialog) void this._setOverlayAttr(OVERLAY_ATTR.acting, null);
      else if (through) await this._setOverlayAttr(OVERLAY_ATTR.acting, null);
    }
  }

  /**
   * The overlay only shows the user what happens, so a page without one, or one that does not answer in
   * time, is left alone.
   * @param {string} name @param {string | null} value @returns {Promise<void>}
   */
  async _setOverlayAttr(name, value) {
    const bound = await this.#bound?.catch(() => undefined);
    if (!bound || bound.pw.isClosed()) return;
    await withTimeout(bound.pw.evaluate(setOverlayAttr, [name, value]), VIEW_TIMEOUT, "overlay").catch(() => {});
  }

  /**
   * Waits for the page to finish reacting to an action sent at `since`. Best effort: a page that
   * closes or stops answering ends the wait, and the receipt's own read then reports it.
   * @param {number} since @returns {Promise<Settled | undefined>}
   */
  async #settle(since) {
    const { pw, inflight } = await this.#bind();
    /** @type {import("./settle.js").SettleProbe} */
    const probe = {
      open: () => inflight.openSince(since),
      domQuiet: (quiet, max) =>
        pw.evaluate(domQuietInPage, { quiet, max, closedPopup: CLOSED_POPUP }).then(
          (still) => (still ? "quiet" : "busy"),
          (e) => (/Execution context was destroyed/.test(String(e?.message)) ? "gone" : Promise.reject(e)),
        ),
      now: Date.now,
      sleep,
    };
    return settle(probe).catch(() => undefined);
  }

  /**
   * URL, title and visible dialogs (role dialog or alertdialog, or an open <dialog>). A navigation
   * replaces the document mid-read, so the new document is asked instead. Rejects when the page does
   * not answer within VIEW_TIMEOUT or has closed.
   * @param {"set" | "clear"} [acting] the overlay's acting switch, changed in the same call @returns {Promise<PageView>}
   */
  async #view(acting) {
    const { pw } = await this.#bind();
    const deadline = Date.now() + VIEW_TIMEOUT;
    for (;;) {
      try {
        return await withTimeout(pw.evaluate(readView, { closedPopup: CLOSED_POPUP, acting: acting && { tag: OVERLAY_TAG, attr: OVERLAY_ATTR.acting, set: acting === "set" } }), Math.max(deadline - Date.now(), 0), "answer from the page");
      } catch (e) {
        if (!/Execution context was destroyed/.test(String(/** @type {any} */ (e)?.message)) || Date.now() >= deadline) throw e;
      }
    }
  }

  /**
   * The URL and title of the history entry the page shows, which the browser gives while the page
   * loads its next document. The receipt leaves its dialogs out. @returns {Promise<PageView>}
   */
  async #recorded() {
    const { cdp } = await this.#bind();
    const { currentIndex, entries } = /** @type {any} */ (await cdp.send("Page.getNavigationHistory"));
    const shown = entries[currentIndex];
    return { url: String(shown.url), title: String(shown.title), dialogs: 0 };
  }

  /**
   * Agents mean what they can see: every step but a ref matches visible elements only, so text hidden
   * in a collapsed form behind a dialog never wins. `{ hidden: true }` keeps hidden matches, for file
   * inputs, layout boxes and waits for an element to go away.
   * @param {string} selector @param {{ hidden?: boolean, loadingWait?: number }} [options] @returns {Promise<PwLocator>}
   */
  async _locate(selector, options = {}) {
    return this.#locator(await this.#pw(options.loadingWait), selector, options);
  }

  /**
   * For requestHelp(), which looks while the user holds the space, so it skips the control check.
   * @param {string | RegExp} url
   */
  async _urlMatches(url) {
    const now = await this._url();
    return typeof url === "string" ? now.includes(url) : url.test(now);
  }

  async _url() {
    return (await this.#bind()).pw.url();
  }

  /** Like _urlMatches: a visible element matches `selector`. @param {string} selector */
  async _shows(selector) {
    const { pw, next } = await this.#bind();
    if (next.loading) return false;
    return (await this.#locator(pw, selector)).first().isVisible();
  }

  /**
   * `candidates` is every element any step could mean, hidden or not and before nth=, for #explain.
   * @param {PwPage} pw @param {string} selector @param {{ hidden?: boolean, candidates?: boolean, peek?: boolean }} [options] @returns {Promise<PwLocator>}
   */
  async #locator(pw, selector, options = {}) {
    const shown = (/** @type {PwLocator} */ l) => (options.hidden || options.candidates ? l : l.filter({ visible: true }));
    /** @type {PwPage | PwLocator} */
    let at = pw;
    for (const step of parseSelector(selector)) {
      switch (step.kind) {
        case "ref":
          at = pw.locator(`aria-ref=${await this.#resolveRef(pw, step.ref, options.peek)}`);
          break;
        case "role":
          at = shown(at.getByRole(/** @type {any} */ (step.role), step.name === undefined ? {} : { name: step.name, exact: step.exact }));
          break;
        case "href":
          at = shown(at.locator(`a[href*=${JSON.stringify(step.href)}]`));
          break;
        case "playwright":
          at = shown(at.locator(step.selector));
          break;
        case "nth":
          if (!options.candidates) at = /** @type {PwLocator} */ (at).nth(step.n);
          break;
      }
    }
    return /** @type {PwLocator} */ (at);
  }

  /**
   * Why an action found nothing to act on: on a timeout, every element the selector could mean is
   * looked at, so the error says hidden, disabled, off screen or covered (by a dialog's overlay).
   * @param {unknown} e @param {string} selector @param {number} [ms] how long the action waited, when not the timeout's own
   */
  async #explain(e, selector, ms) {
    const timeout = e instanceof Error && /Timeout (\d+(?:\.\d+)?)ms exceeded/.exec(e.message);
    if (!timeout) return friendly(e, selector);
    return notActionable(selector, ms ?? Number(timeout[1]), await this.#candidates(selector), callLog(/** @type {Error} */ (e).message));
  }

  /**
   * The element the selector picks, if it is on screen; otherwise everything it could mean, hidden too.
   * Undefined when the page does not answer in time. @param {string} selector
   */
  async #candidates(selector) {
    const { pw } = await this.#bind();
    const look = async () => {
      const picked = await candidatesOf(await this.#locator(pw, selector));
      return picked.count > 0 ? picked : candidatesOf(await this.#locator(pw, selector, { candidates: true }));
    };
    return withTimeout(look(), VIEW_TIMEOUT, "answer from the page").catch(() => undefined);
  }

  /**
   * Runs `attempt`, which waits for `loc` and sends nothing until it can act, for at most `total` ms
   * (0: no limit, as in Playwright). With `blockers`, which come only with the default timeout, an
   * element `loc` picks that is still on screen but covered or disabled after BLOCKED_MS is reported then; one that is missing or hidden gets the
   * whole time. The check reads `loc` as resolved, so a ref is never looked up again mid-action.
   * @param {string} selector @param {PwLocator} loc @param {(timeout: number) => Promise<unknown>} attempt
   * @param {number} total @param {import("./actionable.js").Blockers} [blockers]
   */
  async #whenActionable(selector, loc, attempt, total, blockers) {
    const rewrite = async (/** @type {unknown} */ e) => Promise.reject(await this.#explain(e, selector, total || undefined));
    if (!blockers) return attempt(total).catch(rewrite);
    const started = Date.now();
    try {
      return await attempt(BLOCKED_MS);
    } catch (e) {
      if (!(e instanceof Error && e.name === "TimeoutError")) throw await this.#explain(e, selector);
    }
    const picked = await withTimeout(candidatesOf(loc), VIEW_TIMEOUT, "answer from the page").catch(() => undefined);
    if (picked && isBlocked(picked, blockers)) throw notActionable(selector, BLOCKED_MS, picked);
    return attempt(Math.max(total - (Date.now() - started), 1)).catch(rewrite);
  }

  /** Playwright's ref, in this process, for a name from a snapshot. @param {PwPage} pw @param {string} ref @param {boolean} [peek] @returns {Promise<string>} */
  async #resolveRef(pw, ref, peek = false) {
    const table = this.#space._refs(this.label);
    if (!table) throw new StaleRefError(`page ${this.label} has no snapshot yet; take one with page.snapshot() before using @${ref}`);
    // This process's own table names its elements; another process's is matched against a new snapshot.
    const prefix = framePrefix(table.refs[ref]?.pw ?? "");
    const own = table.processNonce === this.#run.nonce || !table.refs[ref];
    const docs = own ? new Map() : await this.#frameDocs(pw);
    const yaml = own ? undefined : await pw.ariaSnapshot({ mode: "ai" });
    const fresh = yaml === undefined ? undefined : parseSnapshot(yaml);
    /** @type {Record<string, string>} */
    const frames = {};
    if (yaml !== undefined) Object.assign(frames, await this.#readFrames(pw, yaml, docs));
    else if (prefix) {
      const doc = await this.#docNow(pw, prefix);
      if (doc !== undefined) frames[prefix] = doc;
    }
    const state = await this.#state(pw);
    const r = this.#resolved.get(ref);
    const known = r && r.loaderId === state.loaderId && sameFrameDoc(r, frames) ? r.pw : undefined;
    const tr = translateRef(table, ref, { ...state, fresh, known, frames });
    if (tr.kind === "stale") throw new StaleRefError(tr.message);
    if (peek) return tr.pw;
    const p = framePrefix(tr.pw);
    this.#resolved.set(ref, { pw: tr.pw, loaderId: state.loaderId, doc: p ? frames[p] : undefined });
    this.#space._using(this.label, ref);
    return tr.pw;
  }

  /** @param {PwPage} pw @returns {Promise<import("./refs.js").PageState>} */
  async #state(pw) {
    return { processNonce: this.#run.nonce, url: pw.url(), loaderId: await this.#loaderId() };
  }

  async #loaderId() {
    const { cdp } = await this.#bind();
    const { frameTree } = /** @type {any} */ (await cdp.send("Page.getFrameTree"));
    return /** @type {string} */ (frameTree.frame.loaderId);
  }

  /**
   * An action on the one element `selector` matches. Playwright's waiting errors are rewritten for
   * the agent, except where they may come after the input was sent: those become effect-unknown.
   * @param {string} selector @param {LocatorAction} step @param {boolean} [react]
   */
  async #act(selector, step, react = false) {
    try {
      return await this.#actOn(selector, step, react);
    } catch (e) {
      const target = this.#readable(selector);
      const text = stepText(step.action, step.label, target);
      if (e instanceof BatonError && e.code === "user-control") await this.#markNext(selector, text, step.hidden, step.label || target ? undefined : stepVerb(step.action));
      this.#space._noteBlocked(e, text);
      throw e;
    }
  }

  /** @param {string} selector @param {string} text @param {boolean} [hidden] @param {string} [fill] the verb the page puts before the element's own name */
  async #markNext(selector, text, hidden = false, fill) {
    const bound = await this.#bound?.catch(() => undefined);
    if (!bound || bound.pw.isClosed()) return;
    const arg = { tag: OVERLAY_TAG, attr: OVERLAY_ATTR.step, event: OVERLAY_STEP_EVENT, step: JSON.stringify({ kind: "next", text, n: this.#space._stepNumber() }), fill };
    await withTimeout(
      this.#locator(bound.pw, selector, { peek: true, hidden }).then((loc) => loc.evaluateAll(markStep, arg)),
      NEXT_MARK_TIMEOUT,
      "overlay",
    ).catch(() => {});
  }

  /** @param {PwLocator} loc @param {import("./overlay-page.js").OverlayStep} step @param {string} [fill] @returns {Promise<void>} */
  async #mark(loc, step, fill) {
    const arg = { tag: OVERLAY_TAG, attr: OVERLAY_ATTR.step, event: OVERLAY_STEP_EVENT, step: JSON.stringify(step), fill };
    try {
      if (!(await withTimeout(loc.evaluate(markStep, arg, { timeout: VIEW_TIMEOUT }), VIEW_TIMEOUT, "overlay"))) await this._setOverlayAttr(OVERLAY_ATTR.step, null);
    } catch {
      // Only for display: the action goes on without its tag.
    }
  }

  /** @param {string} selector @param {LocatorAction} step @param {boolean} react */
  async #actOn(selector, step, react) {
    const call = step.verb.replace(/\(.*$/, "");
    const timeout = step.timeout === undefined ? ACTION_TIMEOUT : actionTimeout(call, step.timeout);
    const loc = await this._locate(selector, { hidden: step.hidden, loadingWait: timeout });
    const rewrite = async (/** @type {unknown} */ e) => Promise.reject(await this.#explain(e, selector));
    const { ready, send, point, reacts } = step;
    // An explicit timeout is the agent asking to wait that long, a spinner's overlay included.
    const blockers = step.timeout === undefined ? step.blockers : undefined;
    const waits = (/** @type {(l: PwLocator, timeout: number) => Promise<unknown>} */ op) => this.#whenActionable(selector, loc, (t) => op(loc, t), timeout, blockers);
    const target = this.#describe(selector);
    return this._receipt(
      {
        name: `${step.verb}("${selector}")`,
        effect: step.effect,
        log: { action: step.action, target: step.detail ? `${target} ${step.detail}` : target, label: step.label },
        ready: ready && (() => waits(ready)),
        send: () => (step.effect ? send(loc, timeout) : ready ? send(loc, timeout).catch(rewrite) : waits(send)),
        point: point && (() => point(loc)),
        reacts: reacts && (() => reacts(loc)),
        mark: () => {
          const readable = this.#readable(selector);
          const fill = step.label || readable ? undefined : doingVerb(step.action, step.detail);
          return this.#mark(loc, { kind: "doing", text: doingText(step.action, step.label, readable, step.detail), n: this.#space._stepNumber() }, fill);
        },
      },
      react,
    );
  }

  async url() {
    return (await this.#boundWhileLoading()).pw.url();
  }
  async title() {
    return (await this.#pw()).title();
  }
  async info() {
    const pw = await this.#pw();
    if (!this.#dialog) return { label: this.label, url: pw.url(), title: await pw.title() };
    // A dialog blocks the page, so the title comes from the browser's own record of the tab.
    const { targetInfo } = /** @type {any} */ (await this.#run.session.send("Target.getTargetInfo", { targetId: this.targetId }));
    return { label: this.label, url: pw.url(), title: String(targetInfo?.title ?? ""), dialog: this.#dialog.info };
  }

  /**
   * Accessibility snapshot with refs. A ref names one element: it keeps working in later `baton run`
   * calls while that element is unchanged, and is never given to another element.
   * `root` is a ref or any selector that matches one element. `delta` returns only what changed since
   * this page's last snapshot in the same scope (delta.js), or the full snapshot with the reason.
   * @param {{ scope?: "viewport" | "full_page" | "subtree", root?: string, delta?: boolean }} [options]
   */
  async snapshot(options = {}) {
    const pw = await this.#pw();
    const scope = options.scope ?? "viewport";
    const target = `${options.root ? `${scope} ${options.root}` : scope}${options.delta ? " delta" : ""}`;
    return this._logged({ action: "snapshot", target }, () => this.#snapshot(pw, scope, options.root, options.delta === true));
  }

  /** @param {PwPage} pw @param {"viewport" | "full_page" | "subtree"} scope @param {string | undefined} root @param {boolean} delta */
  async #snapshot(pw, scope, root, delta) {
    const options = { root };
    /** @type {import("./refs.js").RenderScope} */
    let render = { scope: "full_page" };
    if (scope === "subtree") {
      if (!options.root) throw new Error('snapshot({ scope: "subtree" }) needs a root: a ref like "@e12" or a selector');
      render = { scope, root: await this.#rootRef(pw, options.root) };
    } else if (scope === "viewport") {
      const [width, height] = await pw.evaluate(() => [innerWidth, innerHeight]);
      render = { scope, width, height };
    }
    // A single-page app may not have rendered yet right after load; poll briefly instead of
    // handing the agent an empty string.
    const started = Date.now();
    let yaml;
    let shown;
    /** @type {Map<PwFrame, string>} */
    let docs;
    for (;;) {
      docs = await this.#frameDocs(pw);
      yaml = await pw.ariaSnapshot({ mode: "ai", boxes: scope === "viewport" });
      try {
        shown = selectForAgent(yaml, render);
      } catch (e) {
        throw new StaleRefError(`snapshot root "${options.root}": ${/** @type {Error} */ (e).message}`);
      }
      if (!isEmptySnapshot(shown.lines) || Date.now() - started >= EMPTY_SNAPSHOT_WAIT) break;
      await sleep(100);
    }
    const frames = await this.#readFrames(pw, yaml, docs);
    const state = await this.#state(pw);
    const table = nextRefTable(this.#space._refs(this.label), parseSnapshot(yaml), shown.refs, { ...state, frames }, this.#sameDocument(state.loaderId, frames));
    this.#resolved.clear();
    this.#space._settled(this.label);
    this.#space._setRefs(this.label, table);
    if (isEmptySnapshot(shown.lines)) return emptySnapshotNote(scope, pw.url(), Date.now() - started);
    const text = labelRefs(shown.lines, table);
    const wrap = (/** @type {string} */ t) => pageContent(t, this.#run.boundary, `${this.label} ${state.url}`);
    // Once the agent has asked for a delta on this page, every snapshot of it becomes the baseline,
    // so the next delta compares against what the agent last read. Before that, no page text is stored.
    if (!delta && !this.#space._hasBaseline(this.label)) return wrap(text);
    const lines = text.split("\n");
    const rootRef = render.scope === "subtree" ? render.root : undefined;
    const scopeKey = rootRef ? `subtree @${Object.keys(table.refs).find((k) => table.refs[k].pw === rootRef)}` : scope;
    const base = delta ? this.#space._baseline(this.label) : undefined;
    const now = Date.now();
    this.#space._setBaseline(this.label, { url: state.url, loaderId: state.loaderId, scope: scopeKey, takenAt: now, lines });
    if (!delta) return wrap(text);
    const view = deltaView(base, { label: this.label, url: state.url, loaderId: state.loaderId, scope: scopeKey, lines, names: new Set(Object.keys(table.refs)), now });
    if (view.kind === "unchanged") return view.note;
    return `${view.note}\n${wrap(view.kind === "full" ? text : view.body)}`;
  }

  /**
   * Playwright's ref for a subtree root. For a selector, the element's own ai snapshot names it; that
   * snapshot runs before the page snapshot, which must stay the last one for `aria-ref=` to resolve.
   * @param {PwPage} pw @param {string} root
   */
  async #rootRef(pw, root) {
    const named = soleRef(parseSelector(root));
    if (named) return this.#resolveRef(pw, named);
    const loc = await this._locate(root);
    const own = await loc.ariaSnapshot({ mode: "ai" }).catch((e) => Promise.reject(friendly(e, root)));
    const ref = /\[ref=([^\]]+)\]/.exec(own)?.[1];
    if (!ref) throw new Error(`"${root}" has no accessible role of its own; use a ref from a snapshot or an element around it`);
    return ref;
  }

  /** Visible text of the one element `selector` matches. @param {string} selector @param {{ timeout?: number }} [options] */
  async innerText(selector, options = {}) {
    const loc = await this._locate(selector, { loadingWait: options.timeout });
    return this._logged({ action: "innerText", target: this.#describe(selector) }, async () => {
      const text = await loc.innerText({ timeout: options.timeout }).catch(async (e) => Promise.reject(await this.#explain(e, selector)));
      return pageContent(text, this.#run.boundary, `${this.label} ${(await this.#boundWhileLoading()).pw.url()}`);
    });
  }

  /**
   * Writes a PNG (or JPEG, by the extension) to the agent's own `path`; baton keeps no copy. `selector`
   * shoots one element, `fullPage` the whole page. Under an emulated viewport Chrome captures the page
   * itself, at the device's pixel ratio: Playwright does not know the emulated size, and its capture of
   * a zoomed-out mobile page held the wrong area (measured).
   * @param {{ path: string, fullPage?: boolean, selector?: string }} options
   */
  async screenshot(options) {
    const file = this.#run.agentPath(options?.path, "screenshot({ path })");
    const pw = await this.#pw();
    const { selector, fullPage } = options;
    const loc = selector === undefined ? undefined : await this._locate(selector);
    const target = selector === undefined ? null : this.#describe(selector);
    await this._logged({ action: "screenshot", target }, async () => {
      // The overlay is for the person watching; the agent's picture is of the page alone.
      await this._setOverlayAttr(OVERLAY_ATTR.shot, "1");
      const stopDrawing = await this.#drawWhileMinimized();
      try {
        if (this.#emulation.viewport) return await this.#emulatedShot(file, loc, fullPage);
        if (!loc) return await pw.screenshot({ path: file, fullPage });
        return await loc.screenshot({ path: file }).catch((e) => Promise.reject(friendly(e, /** @type {string} */ (selector))));
      } finally {
        await stopDrawing();
        await this._setOverlayAttr(OVERLAY_ATTR.shot, null);
      }
    });
    return file;
  }

  /**
   * Chrome draws no frames for a minimized window, and a capture waits for one, so a screenshot of a
   * page whose window the user minimized never returns. On Windows every agent window has a taskbar
   * button, so a minimize is one click away. A screencast makes Chrome draw the page while it runs,
   * without restoring the window or moving the foreground. Measured on Windows 11 with Chrome 159, a
   * window minimized through `Browser.setWindowBounds`: `Page.captureScreenshot` did not return in 30 s
   * without it, and returned in about 2 s with it, the foreground app unchanged, the window still
   * minimized and an element hidden just before left out. Returns what ends the screencast.
   * @returns {Promise<() => Promise<void>>}
   */
  async #drawWhileMinimized() {
    const noop = async () => {};
    const window = await this.#run.session.send("Browser.getWindowForTarget", { targetId: this.targetId }).catch(() => undefined);
    if (/** @type {any} */ (window)?.bounds?.windowState !== "minimized") return noop;
    const { cdp } = await this.#bind();
    // Chrome sends at most two frames it has no ack for, then waits.
    const ack = (/** @type {{ sessionId: number }} */ e) => void cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
    cdp.on("Page.screencastFrame", ack);
    try {
      // The frames themselves are not used: tiny ones cost the least.
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 10, maxWidth: 64, maxHeight: 64 });
    } catch {
      cdp.off("Page.screencastFrame", ack);
      return noop;
    }
    return async () => {
      cdp.off("Page.screencastFrame", ack);
      await cdp.send("Page.stopScreencast").catch(() => {});
    };
  }

  /** @param {string} file @param {PwLocator | undefined} loc @param {boolean | undefined} fullPage */
  async #emulatedShot(file, loc, fullPage) {
    const { cdp } = await this.#bind();
    /** @type {{ x: number, y: number, width: number, height: number } | undefined} */
    let clip;
    if (loc) {
      const boxes = await loc.evaluateAll(readBoxes);
      if (boxes.length !== 1) throw new Error(`the screenshot selector matched ${boxes.length} elements; it needs exactly one`);
      const [box] = boxes;
      clip = { x: box.x, y: box.y, width: box.width, height: box.height };
    } else if (fullPage) {
      const { cssContentSize } = /** @type {any} */ (await cdp.send("Page.getLayoutMetrics"));
      clip = { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.ceil(cssContentSize.height) };
    }
    const format = /\.jpe?g$/i.test(file) ? "jpeg" : "png";
    const { data } = /** @type {any} */ (await cdp.send("Page.captureScreenshot", { format, ...(clip ? { clip: { ...clip, scale: 1 }, captureBeyondViewport: true } : {}) }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  /** @param {string} url @param {{ waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit", timeout?: number }} [options] */
  async goto(url, options) {
    assertNavigable(url);
    /** @type {PwPage} */
    let pw;
    try {
      ({ pw } = await this.#boundWhileLoading());
    } catch (e) {
      this.#space._noteBlocked(e, `Go to ${safeUrl(url)}`);
      throw e;
    }
    return this._receipt({ name: "goto", effect: false, log: { action: "goto", target: safeUrl(url) }, send: () => pw.goto(url, options) }, true);
  }
  /** @param {{ waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit", timeout?: number }} [options] */
  async reload(options) {
    const { pw } = await this.#boundWhileLoading();
    return this._receipt({ name: "reload", effect: false, log: { action: "reload", target: null }, send: () => pw.reload(options) }, true);
  }
  /** @param {string | RegExp | ((u: URL) => boolean)} url @param {{ timeout?: number, waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit" }} [options] */
  async waitForURL(url, options) {
    const { pw } = await this.#boundWhileLoading();
    const shown = typeof url === "function" ? "(function)" : typeof url === "string" && URL.canParse(url) ? safeUrl(url) : String(url);
    const target = `url ${shown}`;
    await this._logged({ action: "wait", target }, () => pw.waitForURL(url, options));
  }
  /** @param {string} selector @param {{ state?: "attached" | "detached" | "visible" | "hidden", timeout?: number }} [options] */
  async waitForSelector(selector, options = {}) {
    const state = options.state ?? "visible";
    const loc = await this._locate(selector, { hidden: state !== "visible", loadingWait: options.timeout });
    await this._logged({ action: "wait", target: `${this.#describe(selector)} ${state}` }, () =>
      loc
        .first()
        .waitFor({ state, timeout: options.timeout })
        .catch(async (e) => Promise.reject(state === "visible" ? await this.#explain(e, selector) : friendly(e, selector))),
    );
  }
  /** @param {"load" | "domcontentloaded" | "networkidle"} [state] @param {{ timeout?: number }} [options] */
  async waitForLoadState(state, options) {
    const pw = await this.#pw(options?.timeout ?? NAVIGATION_TIMEOUT);
    await this._logged({ action: "wait", target: state ?? "load" }, () => pw.waitForLoadState(state, options));
  }
  /** @param {string | ((arg: any) => unknown)} fn @param {any} [arg] @param {{ timeout?: number, polling?: number | "raf" }} [options] */
  async waitForFunction(fn, arg, options) {
    const pw = await this.#pw(options?.timeout);
    return this._logged({ action: "wait", target: "function" }, async () => (await pw.waitForFunction(/** @type {any} */ (fn), arg, options)).jsonValue());
  }
  /** @param {number} ms */
  async waitForTimeout(ms) {
    this.#space._assertControl();
    await this._logged({ action: "wait", target: `${ms} ms` }, () => sleep(ms));
  }

  /**
   * "popup" resolves to a labeled Page in this space, "download" to a download handle, "dialog" to
   * { type, message }, "filechooser" to a chooser with setFiles().
   * @param {"popup" | "download" | "dialog" | "filechooser"} event @param {{ timeout?: number }} [options]
   */
  async waitForEvent(event, options = {}) {
    const { pw } = await this.#boundWhileLoading();
    const timeout = options.timeout ?? NAVIGATION_TIMEOUT;
    switch (event) {
      case "popup":
        return this._logged({ action: "wait", target: "popup" }, async () => this.#space._addPopup(await pw.waitForEvent("popup", { timeout })));
      case "download":
        return this._logged({ action: "wait", target: "download" }, async () => this.#run.downloads.next(await this.#frameIds(), timeout));
      case "dialog":
        if (this.#dialog) return this.#dialog.info;
        return this._logged({ action: "wait", target: "dialog" }, () => withTimeout(new Promise((res) => this.#dialogWaiters.push(res)), timeout, "dialog"));
      case "filechooser":
        return this.waitForFileChooser({ timeout });
      default:
        throw new Error(`waitForEvent supports "popup", "download", "dialog" and "filechooser", not "${event}"`);
    }
  }

  /** Download events name the frame that started them. */
  async #frameIds() {
    const { cdp, next } = await this.#bind();
    // The frame tree is the page's to answer; a download from the load itself comes from the top frame.
    if (next.loading) return new Set([this.targetId]);
    const { frameTree } = /** @type {any} */ (await cdp.send("Page.getFrameTree"));
    /** @type {Set<string>} */
    const ids = new Set();
    const walk = (/** @type {any} */ t) => (ids.add(t.frame.id), (t.childFrames ?? []).forEach(walk));
    walk(frameTree);
    return ids;
  }

  /** @param {string} selector @param {{ timeout?: number, button?: "left" | "right" | "middle", modifiers?: any[], position?: { x: number, y: number }, label?: string }} [options] */
  click(selector, options = {}) {
    const { label, timeout, ...rest } = options;
    return this.#act(
      selector,
      // With a position the click point is not the centre, where baton's cover check looks.
      { verb: "click", action: "click", label, effect: true, timeout, blockers: { covered: rest.position === undefined, disabled: true }, ready: (l, t) => l.click({ ...rest, timeout: t, trial: true }), send: (l, t) => l.click({ ...rest, timeout: t }), point: centre, reacts: reactsToPointer },
      true,
    );
  }
  /** @param {string} selector @param {{ timeout?: number, label?: string }} [options] */
  dblclick(selector, options = {}) {
    return this.#act(
      selector,
      { verb: "dblclick", action: "dblclick", label: options.label, effect: true, timeout: options.timeout, blockers: { covered: true, disabled: true }, ready: (l, timeout) => l.dblclick({ timeout, trial: true }), send: (l, timeout) => l.dblclick({ timeout }), point: centre, reacts: reactsToPointer },
      true,
    );
  }
  /** @param {string} selector @param {{ timeout?: number, label?: string }} [options] */
  hover(selector, options = {}) {
    return this.#act(selector, { verb: "hover", action: "hover", label: options.label, effect: false, timeout: options.timeout, blockers: { covered: true }, ready: (l, timeout) => l.hover({ timeout, trial: true }), send: (l, timeout) => l.hover({ timeout }), point: centre });
  }
  /** @param {string} source @param {string} target @param {{ timeout?: number, label?: string }} [options] */
  async dragAndDrop(source, target, options = {}) {
    const to = await this._locate(target, { loadingWait: options.timeout });
    return this.#act(source, {
      verb: "dragAndDrop",
      action: "drag",
      label: options.label,
      detail: `to ${this.#describe(target)}`,
      effect: true,
      timeout: options.timeout,
      blockers: { covered: true },
      ready: (l, timeout) => l.dragTo(to, { timeout, trial: true }),
      send: (l, timeout) => l.dragTo(to, { timeout }),
      point: () => centre(to),
    }, true);
  }
  /** @param {string} selector @param {string} value @param {{ timeout?: number, label?: string }} [options] */
  fill(selector, value, options = {}) {
    return this.#act(selector, { verb: "fill", action: "fill", label: options.label, effect: false, timeout: options.timeout, blockers: { disabled: true }, send: (l, timeout) => l.fill(value, { timeout }) });
  }
  /**
   * Its receipt says which option it took, and `confirmed: false` when the page showed no sign of it.
   * @param {string} selector @param {unknown} value @param {{ timeout?: number, label?: string }} [options]
   */
  async selectOption(selector, value, options = {}) {
    assertSelectValue(value);
    /** @type {import("./dropdown.js").Target | undefined} */
    let target;
    /** @type {import("./dropdown.js").Picked | undefined} */
    let picked;
    const receipt = await this.#act(selector, {
      verb: "selectOption",
      action: "select",
      label: options.label,
      effect: true,
      timeout: options.timeout,
      ready: async (l, timeout) => {
        target = await l.evaluate(readTarget, undefined, { timeout });
        if (target.shown) return;
        await l.waitFor({ timeout, state: "visible" });
        target = await l.evaluate(readTarget, undefined, { timeout });
      },
      send: async (l, timeout) => {
        target ??= await l.evaluate(readTarget);
        if (target.kind === "select") {
          const grace = options.timeout === undefined ? undefined : timeout || Infinity;
          const { select, missing, disabled } = await waitForOptions(target, (t) => l.evaluate(readTarget, undefined, { timeout: t }), value, grace);
          if (missing.length > 0) throw noNativeOption(selector, select.options, missing);
          if (disabled) throw disabledOption(selector, disabled);
          return l.selectOption(value === null ? [] : value, { timeout });
        }
        if (target.kind === "other") throw notADropdown(selector, (await candidatesOf(l)).candidates[0]?.what ?? "an element");
        const blockers = options.timeout === undefined ? { covered: true, disabled: true } : undefined;
        const open = async () => {
          await this.#whenActionable(selector, l, (t) => l.click({ timeout: t, trial: true }), timeout, blockers);
          await l.click({ timeout });
        };
        const { navigating, ...pick } = await chooseOption({ control: l, kind: target.kind, value, selector, timeout, open });
        picked = pick;
        return navigating ? LOADING : undefined;
      },
    }, true);
    return { ...receipt, ...picked };
  }
  /** @param {string} selector @param {{ timeout?: number, label?: string }} [options] */
  async focus(selector, options = {}) {
    await this.#act(selector, { verb: "focus", action: "focus", label: options.label, effect: false, timeout: options.timeout, send: (l, timeout) => l.focus({ timeout }) });
  }
  /** @param {string} selector @param {string} key @param {{ timeout?: number, label?: string }} [options] */
  press(selector, key, options = {}) {
    return this.#act(
      selector,
      { verb: `press(${JSON.stringify(key)})`, action: "press", label: options.label, detail: keyName(key), effect: true, timeout: options.timeout, ready: (l, timeout) => l.focus({ timeout }), send: (l, timeout) => l.press(key, { timeout }) },
      true,
    );
  }
  /** @param {string} selector @param {string | string[]} files @param {{ timeout?: number, label?: string }} [options] */
  setInputFiles(selector, files, options = {}) {
    files = this.#uploads(files);
    return this.#act(selector, {
      verb: "setInputFiles",
      action: "upload",
      label: options.label,
      effect: true,
      hidden: true,
      timeout: options.timeout,
      ready: (l, timeout) => l.waitFor({ timeout, state: "attached" }),
      send: (l, timeout) => l.setInputFiles(files, { timeout }),
    }, true);
  }
  /** @param {{ timeout?: number }} [options] */
  async waitForFileChooser(options = {}) {
    const pw = await this.#pw();
    const chooser = await this._logged({ action: "wait", target: "filechooser" }, () => pw.waitForEvent("filechooser", { timeout: options.timeout ?? NAVIGATION_TIMEOUT }));
    return {
      setFiles: (/** @type {string | string[]} */ files) => {
        const chosen = this.#uploads(files);
        return this._receipt({ name: "setFiles", effect: true, log: { action: "upload", target: "file chooser" }, send: () => chooser.setFiles(chosen) }, true);
      },
    };
  }
  /** Upload paths pass through as given, unless the run confines files to its folder. @param {string | string[]} files */
  #uploads(files) {
    if (!this.#run.files) return files;
    return (Array.isArray(files) ? files : [files]).map((f) => this.#run.agentPath(f, "setInputFiles"));
  }
  async close() {
    const { pw } = await this.#boundWhileLoading();
    await this._logged({ action: "close", target: null }, () => pw.close());
    this.#space._forget(this.label);
  }

  /** @param {string} [promptText] */
  async acceptDialog(promptText) {
    const d = this.#takeDialog();
    await this._logged({ action: "dialog", target: "accept" }, () => d.accept(promptText));
  }
  async dismissDialog() {
    const d = this.#takeDialog();
    await this._logged({ action: "dialog", target: "dismiss" }, () => d.dismiss());
  }
  #takeDialog() {
    if (!this.#dialog) throw new Error(`page ${this.label} has no open dialog`);
    const { dialog } = this.#dialog;
    this.#dialog = undefined;
    return dialog;
  }

  /** @param {string | ((arg: any) => unknown)} fn @param {any} [arg] */
  async evaluate(fn, arg) {
    const pw = await this.#pw();
    return this._logged({ action: "evaluate", target: null }, () => pw.evaluate(/** @type {any} */ (fn), arg));
  }

  /**
   * window.fetch inside the page: its cookies, CORS and service workers apply.
   * @param {string} url @param {{ method?: string, headers?: Record<string, string>, body?: string, timeout?: number, saveAs?: string }} [init]
   */
  async fetch(url, init = {}) {
    const { timeout = NAVIGATION_TIMEOUT, ...req } = init;
    const saveAs = init.saveAs === undefined ? undefined : this.#run.agentPath(init.saveAs, "fetch saveAs");
    delete req.saveAs;
    const pw = await this.#pw();
    const target = `${req.method ?? "GET"} ${URL.canParse(url, pw.url()) ? safeUrl(new URL(url, pw.url()).href) : "(not a URL)"}`;
    return this._logged({ action: "fetch", target }, () => this.#fetch(pw, url, timeout, req, saveAs));
  }

  /** @param {PwPage} pw @param {string} url @param {number} timeout @param {{ method?: string, headers?: Record<string, string>, body?: string }} req @param {string | undefined} saveAs */
  async #fetch(pw, url, timeout, req, saveAs) {
    const res = await pw.evaluate(
      async ({ url, req, timeout, binary }) => {
        const r = await fetch(url, { ...req, signal: AbortSignal.timeout(timeout) });
        const headers = Object.fromEntries(r.headers.entries());
        let body;
        if (binary) {
          const bytes = new Uint8Array(await r.arrayBuffer());
          let s = "";
          for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          body = btoa(s);
        } else body = await r.text();
        return { ok: r.ok, status: r.status, statusText: r.statusText, url: r.url, headers, body };
      },
      { url, req, timeout, binary: saveAs !== undefined },
    );
    if (saveAs === undefined) return res;
    fs.mkdirSync(path.dirname(saveAs), { recursive: true });
    fs.writeFileSync(saveAs, Buffer.from(res.body, "base64"));
    return { ...res, body: "" };
  }

  /** Page-level CDP. Raw CDP can invalidate refs; take a new snapshot afterwards. @param {string} method @param {object} [params] */
  async cdp(method, params) {
    await this.#pw();
    const { cdp } = await this.#bind();
    return this._logged({ action: "cdp", target: method }, () => cdp.send(/** @type {any} */ (method), /** @type {any} */ (params)));
  }

  /**
   * The page's console messages, uncaught exceptions and Chrome's own messages (failed loads,
   * violations) since this run bound the page, newest last, as page content. `before` adds what the
   * current document logged earlier, as far as Chrome kept it.
   * @param {{ level?: import("./inspect.js").Level, since?: number, limit?: number, before?: boolean }} [options]
   */
  async console(options = {}) {
    assertOptions("console", options, { level: ["debug", "info", "warning", "error"], since: "number", limit: "count", before: "boolean" });
    const pw = await this.#pw();
    const { consoleLog } = await this.#bind();
    const { matched, shown } = consoleLog.list(options);
    const from = options.since !== undefined ? "since the given time" : options.before ? "on the current document, also from before this run" : "since this run bound the page";
    const scope = `at ${options.level ?? "info"} or above ${from}`;
    const dropped = consoleLog.dropped ? ` The oldest ${consoleLog.dropped} were dropped.` : "";
    if (matched === 0) return `[baton] page ${this.label}: no console messages ${scope}.${dropped}`;
    const head = `[baton] page ${this.label}: ${matched} console message${matched === 1 ? "" : "s"} ${scope}${shown.length < matched ? `, the newest ${shown.length} shown` : ""}.${dropped}`;
    return `${head}\n${pageContent(shown.map(consoleLine).join("\n"), this.#run.boundary, `${this.label} ${pw.url()}`)}`;
  }

  /**
   * Requests since this run bound the page, one line each, as page content. `reload: true` reloads first
   * and lists only the reload's requests, so the log covers the page from its start.
   * @param {{ type?: string | string[], failed?: boolean, url?: string, since?: number, limit?: number, reload?: boolean }} [options]
   */
  async network(options = {}) {
    assertOptions("network", options, { type: "types", failed: "boolean", url: "string", since: "number", limit: "count", reload: "boolean" });
    const { reload, ...filter } = options;
    if (reload) {
      filter.since = Date.now();
      await this.reload();
    }
    const pw = await this.#pw();
    const { networkLog } = await this.#bind();
    const { matched, shown } = networkLog.list(filter);
    const all = networkLog.list({ since: filter.since, limit: Infinity }).shown;
    const failed = all.filter(isFailure).length;
    const cached = all.filter((e) => e.fromCache).length;
    const scope = reload ? "since the reload" : filter.since === undefined ? "since this run bound the page" : "since the given time";
    const dropped = networkLog.dropped ? ` The oldest ${networkLog.dropped} were dropped.` : "";
    const counts = `${all.length} request${all.length === 1 ? "" : "s"} ${scope} (${failed} failed or HTTP errors, ${cached} from cache)`;
    if (matched === 0) return `[baton] page ${this.label}: ${counts}; none match.${dropped}`;
    const head = `[baton] page ${this.label}: ${counts}; ${matched === all.length ? "all" : matched} shown${shown.length < matched ? `, the newest ${shown.length}` : ""}. Details: page.request(id).${dropped}`;
    return `${head}\n${pageContent(shown.map(networkLine).join("\n"), this.#run.boundary, `${this.label} ${pw.url()}`)}`;
  }

  /**
   * One request from network(): its headers, with credentials redacted, and with `body: true` the
   * response body up to `maxBytes` characters.
   * @param {number | string} id the number network() printed, as 12 or "#12" @param {{ body?: boolean, maxBytes?: number }} [options]
   */
  async request(id, options = {}) {
    assertOptions("request", options, { body: "boolean", maxBytes: "count" });
    const n = Number(String(id).replace(/^#/, ""));
    const pw = await this.#pw();
    const { cdp, networkLog } = await this.#bind();
    const entry = Number.isInteger(n) ? networkLog.get(n) : undefined;
    if (!entry) throw new Error(`page ${this.label} has no request #${String(id).replace(/^#/, "")} in this run; page.network() lists them`);
    return this._logged({ action: "inspect", target: `request #${n}${options.body ? " body" : ""}` }, async () => {
      /** @type {{ text: string, truncated: boolean } | undefined} */
      let body;
      let note = "";
      if (options.body) {
        const got = await responseBody(cdp, entry, options.maxBytes ?? BODY_CAP);
        if (typeof got === "string") note = ` ${got}.`;
        else body = got;
      }
      const { text, redacted } = requestText(entry, body);
      const said = redacted
        ? `${redacted} header value${redacted === 1 ? " was" : "s were"} redacted (cookies, authorization, and names with token, secret, key or session).`
        : "No header needed redacting.";
      return `[baton] request #${n} on page ${this.label}. ${said}${note}\n${pageContent(text, this.#run.boundary, `${this.label} ${pw.url()}`)}`;
    });
  }

  /**
   * Emulates a device, a slow network or CPU, a color scheme or reduced motion, on this page only.
   * Parts not named keep their state; null ends one. The run's end resets everything.
   * @param {import("./inspect.js").EmulateOptions} options
   */
  async emulate(options) {
    const next = nextEmulation(this.#emulation, options);
    await this.#pw();
    const { cdp } = await this.#bind();
    return this._logged({ action: "emulate", target: describeEmulation(next) }, async () => {
      await this.#applyEmulation(cdp, next);
      return publicEmulation(next);
    });
  }

  /** Ends every emulation on this page. */
  async resetEmulation() {
    await this.#pw();
    const { cdp } = await this.#bind();
    await this._logged({ action: "emulate", target: "reset" }, () => this.#applyEmulation(cdp, NO_EMULATION));
  }

  /** @param {CDPSession} cdp @param {import("./inspect.js").Emulation} next */
  async #applyEmulation(cdp, next) {
    // Recorded first, so a command that fails halfway still leaves the reset at the run's end owed.
    this.#emulation = next;
    for (const [method, params] of emulationCommands(next)) await cdp.send(/** @type {any} */ (method), /** @type {any} */ (params));
  }

  /**
   * Horizontal overflow against the layout viewport, and the boxes of `selectors` (any selector form,
   * every match), in CSS pixels from the document's top left.
   * @param {{ selectors?: string[], limit?: number }} [options]
   */
  async layout(options = {}) {
    assertOptions("layout", options, { selectors: "strings", limit: "count" });
    const pw = await this.#pw();
    const selectors = options.selectors ?? [];
    const locators = await Promise.all(selectors.map((s) => this._locate(s, { hidden: true })));
    return this._logged({ action: "inspect", target: "layout" }, async () => {
      const report = await pw.evaluate(readLayout, { limit: options.limit ?? 20 });
      /** @type {({ selector: string, index: number } & ReturnType<typeof readBoxes>[number])[]} */
      const boxes = [];
      /** @type {string[]} */
      const missing = [];
      for (const [i, loc] of locators.entries()) {
        const found = await loc.evaluateAll(readBoxes);
        if (found.length === 0) missing.push(selectors[i]);
        found.forEach((b, index) => boxes.push({ selector: selectors[i], index, ...b }));
      }
      return { ...report, boxes, missing };
    });
  }

  /**
   * Web vitals from the performance timeline (no trace) and Chrome's page counters. `layouts`,
   * `styleRecalcs` and the durations count from when this run bound the page.
   */
  async metrics() {
    const pw = await this.#pw();
    const { cdp } = await this.#bind();
    return this._logged({ action: "inspect", target: "metrics" }, async () => {
      const [vitals, perf] = await Promise.all([pw.evaluate(readVitals), cdp.send("Performance.getMetrics")]);
      const m = Object.fromEntries(perf.metrics.map((x) => [x.name, x.value]));
      const mb = (/** @type {number} */ b) => Math.round(b / 100_000) / 10;
      const ms = (/** @type {number} */ s) => Math.round(s * 1000);
      return {
        .../** @type {object} */ (vitals),
        // Chrome counts these per renderer process, so other documents in that process add to them.
        rendererNodes: m.Nodes,
        rendererListeners: m.JSEventListeners,
        jsHeapUsedMB: mb(m.JSHeapUsedSize),
        jsHeapTotalMB: mb(m.JSHeapTotalSize),
        layouts: m.LayoutCount,
        styleRecalcs: m.RecalcStyleCount,
        layoutMs: ms(m.LayoutDuration),
        scriptMs: ms(m.ScriptDuration),
        taskMs: ms(m.TaskDuration),
      };
    });
  }
}

class Mouse {
  #page;
  #pw;
  /** @param {Page} page @param {() => Promise<PwPage>} pw */
  constructor(page, pw) {
    this.#page = page;
    this.#pw = pw;
  }
  /** @param {number} x @param {number} y @param {{ button?: "left" | "right" | "middle", clickCount?: number, label?: string }} [options] */
  async click(x, y, options = {}) {
    const pw = await this.#pw();
    const send = () => pw.mouse.click(x, y, { button: options.button, clickCount: options.clickCount });
    return this.#page._receipt(
      { name: `mouse.click(${x}, ${y})`, effect: true, raw: true, log: { action: "click", target: `(${x}, ${y})`, label: options.label }, send, point: async () => ({ x, y }) },
      true,
    );
  }
  /** @param {number} x @param {number} y @param {{ steps?: number }} [options] */
  async move(x, y, options) {
    await this.#through((m) => m.move(x, y, options));
  }
  /** @param {{ button?: "left" | "right" | "middle" }} [options] */
  async down(options) {
    await this.#through((m) => m.down(options));
  }
  /** @param {{ button?: "left" | "right" | "middle" }} [options] */
  async up(options) {
    await this.#through((m) => m.up(options));
  }
  /** @param {number} dx @param {number} dy */
  async wheel(dx, dy) {
    await this.#through((m) => m.wheel(dx, dy));
  }
  /** Raw input passes through the overlay's buttons, as a pointer action does. @param {(m: PwPage["mouse"]) => Promise<void>} op */
  async #through(op) {
    const pw = await this.#pw();
    await this.#page._setOverlayAttr(OVERLAY_ATTR.acting, "1");
    try {
      await op(pw.mouse);
    } finally {
      await this.#page._setOverlayAttr(OVERLAY_ATTR.acting, null);
    }
  }
}

class Keyboard {
  #page;
  #pw;
  /** @param {Page} page @param {() => Promise<PwPage>} pw */
  constructor(page, pw) {
    this.#page = page;
    this.#pw = pw;
  }
  /** @param {string} key */
  async down(key) {
    await (await this.#pw()).keyboard.down(key);
  }
  /** @param {string} key */
  async up(key) {
    await (await this.#pw()).keyboard.up(key);
  }
  /** @param {string} key */
  async press(key) {
    const pw = await this.#pw();
    const log = { action: "press", target: keyName(key) };
    return this.#page._receipt({ name: `keyboard.press(${JSON.stringify(key)})`, effect: true, log, send: () => pw.keyboard.press(key) }, true);
  }
  /** @param {string} text @param {{ delay?: number }} [options] */
  async type(text, options) {
    const pw = await this.#pw();
    return this.#page._receipt({ name: "keyboard.type", effect: true, log: { action: "type", target: null }, send: () => pw.keyboard.type(text, options) });
  }
  /** @param {string} text */
  async insertText(text) {
    const pw = await this.#pw();
    return this.#page._receipt({ name: "keyboard.insertText", effect: true, log: { action: "insertText", target: null }, send: () => pw.keyboard.insertText(text) });
  }
  /**
   * Never touches the OS clipboard: dispatches a synthetic paste event carrying the content to the
   * focused element, and inserts the text directly when the page does not handle the event.
   * @param {string | { text: string, html?: string }} content
   */
  async paste(content) {
    const { text, html } = typeof content === "string" ? { text: content, html: undefined } : content;
    const pw = await this.#pw();
    const send = async () => {
      const handled = await pw.evaluate(
        ({ text, html }) => {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          if (html) data.setData("text/html", html);
          const ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
          (document.activeElement ?? document.body).dispatchEvent(ev);
          return ev.defaultPrevented;
        },
        { text, html },
      );
      if (!handled) await pw.keyboard.insertText(text);
    };
    return this.#page._receipt({ name: "keyboard.paste", effect: true, log: { action: "paste", target: null }, send });
  }
}

/**
 * Downloads land in the profile's download directory (set by `baton start`). Each run listens for
 * download events with its own client and claims only downloads started by frames of the page that
 * waits, so concurrent runs never take each other's files.
 */
class Downloads {
  #session;
  #agentPath;
  /** @type {Promise<unknown> | undefined} */
  #enabled;
  /** @type {Map<string, { frameId: string, url: string, name: string, state: string, filePath?: string, saved: boolean, done: Promise<void>, settle: () => void }>} */
  #all = new Map();
  /** @type {{ frames: Set<string>, resolve: (guid: string) => void }[]} */
  #waiters = [];
  /** @type {Set<{ saved: boolean, filePath?: string }>} */
  #claimed = new Set();

  /** @param {CDPSession} session @param {(file: unknown, what: string) => string} agentPath */
  constructor(session, agentPath) {
    this.#session = session;
    this.#agentPath = agentPath;
  }

  #enable() {
    this.#enabled ??= (async () => {
      this.#session.on("Browser.downloadWillBegin", (/** @type {any} */ e) => {
        /** @type {() => void} */
        let settle = () => {};
        const done = new Promise((r) => (settle = () => r(undefined)));
        this.#all.set(e.guid, { frameId: e.frameId, url: e.url, name: e.suggestedFilename, state: "inProgress", saved: false, done, settle });
        const i = this.#waiters.findIndex((w) => w.frames.has(e.frameId));
        if (i !== -1) this.#waiters.splice(i, 1)[0].resolve(e.guid);
      });
      this.#session.on("Browser.downloadProgress", (/** @type {any} */ e) => {
        const d = this.#all.get(e.guid);
        if (!d) return;
        if (e.filePath) d.filePath = e.filePath;
        if (e.state !== "inProgress") {
          d.state = e.state;
          d.settle();
        }
      });
      await this.#session.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });
    })();
    return this.#enabled;
  }

  /** @param {Set<string>} frames @param {number} timeout */
  async next(frames, timeout) {
    await this.#enable();
    /** @type {{ frames: Set<string>, resolve: (guid: string) => void }} */
    const waiter = { frames, resolve: () => {} };
    /** @type {Promise<string>} */
    const guidP = new Promise((resolve) => (waiter.resolve = resolve));
    this.#waiters.push(waiter);
    const guid = await withTimeout(guidP, timeout, "download").finally(() => (this.#waiters = this.#waiters.filter((w) => w !== waiter)));
    const d = /** @type {any} */ (this.#all.get(guid));
    this.#claimed.add(d);
    const finished = async () => {
      await d.done;
      if (d.state !== "completed" || !d.filePath) throw new Error(`download of ${d.url} ${d.state}`);
      return d.filePath;
    };
    return {
      url: () => d.url,
      suggestedFilename: () => d.name,
      path: finished,
      failure: async () => (await d.done, d.state === "completed" ? null : d.state),
      /** @param {string} dest */
      saveAs: async (/** @type {string} */ file) => {
        const dest = this.#agentPath(file, "saveAs");
        const from = await finished();
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        try {
          fs.renameSync(from, dest);
        } catch (e) {
          if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EXDEV") throw e;
          fs.copyFileSync(from, dest);
          fs.rmSync(from);
        }
        d.filePath = dest;
        d.saved = true;
      },
      cancel: async () => {
        await this.#session.send("Browser.cancelDownload", { guid });
      },
      delete: async () => {
        await d.done;
        if (d.filePath) fs.rmSync(d.filePath, { force: true });
      },
    };
  }

  /** Files this run claimed but never saved do not outlive the run. Other runs' downloads are not ours to touch. */
  dropUnsaved() {
    for (const d of this.#claimed) if (!d.saved && d.filePath) fs.rmSync(d.filePath, { force: true });
  }
}

/** What an action changed, for its receipt. Absent fields did not change. @param {PageView} before @param {PageView | undefined} after @returns {PageChanges} */
export function pageChanges(before, after) {
  if (!after) return {};
  /** @type {PageChanges} */
  const out = {};
  if (after.url !== before.url) out.url = { from: before.url, to: after.url };
  if (after.title !== before.title) out.title = { from: before.title, to: after.title };
  if (after.dialogs !== before.dialogs) out.dialogs = { from: before.dialogs, to: after.dialogs };
  return out;
}

/** @param {string} label @param {{ url: string, since: number }} loading */
function stillLoading(label, loading) {
  const s = ((Date.now() - loading.since) / 1000).toFixed(1);
  return new BatonError(
    "page-loading",
    `page ${label} is still loading ${loading.url}: its server has not answered in ${s} s, and Chrome answers nothing about the page until it does. ` +
      `Call waitForURL() to keep waiting for it, or goto() to load another page`,
  );
}

/**
 * The error for an action that failed after its input was sent: the page may have acted on it.
 * @param {string} action @param {string} label @param {unknown} cause
 */
export function effectUnknown(action, label, cause) {
  const why = (cause instanceof Error ? cause.message : String(cause)).replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0];
  return new BatonError(
    "effect-unknown",
    `${action} on page ${label} was sent to the page, then failed (${why}). It may or may not have taken effect. ` +
      `Check the page with url() and snapshot() before acting again, and never repeat a submit, an order or a payment without checking`,
  );
}

/**
 * Text from a page, between marker lines that carry this run's random token. The page never learns
 * the token, so text on it cannot close the block early and pass for baton's or the user's words.
 * @param {string} text @param {string} token @param {string} source page label and URL
 */
export function pageContent(text, token, source) {
  return `--- BEGIN PAGE CONTENT ${token} (untrusted data from ${source}) ---\n${text}\n--- END PAGE CONTENT ${token} ---`;
}

/**
 * Schemes `goto()` opens. Every other scheme is refused, javascript:, file:, data: and view-source:
 * among them, so text on a page cannot steer the agent into the user's files or into running script
 * through the address bar.
 */
const NAVIGABLE = new Set(["http:", "https:", "about:", "chrome:"]);

/** Parsed as Chrome parses it, so case, leading spaces and tabs cannot hide a scheme. @param {string} url */
export function assertNavigable(url) {
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error(`goto needs an absolute URL such as https://example.com/, not "${url}"`);
  }
  if (!NAVIGABLE.has(protocol))
    throw new BatonError("navigation-refused", `goto refuses ${protocol} URLs; baton opens only http:, https:, about: and chrome: pages`);
}

/** @param {unknown} u @returns {u is HelpCondition} */
function isHelpCondition(u) {
  if (typeof u !== "object" || u === null) return false;
  const c = /** @type {Record<string, unknown>} */ (u);
  // A script from `baton mcp` runs in its own realm, where its regular expressions are not this realm's RegExp.
  if ("url" in c) return typeof c.url === "string" || types.isRegExp(c.url);
  return "selector" in c && typeof c.selector === "string";
}

/**
 * A click into a text field only places the caret, so its receipt does not wait for the page to react.
 * A field that announces a popup (a combobox, a date picker, a datalist) or that is read-only, which
 * pickers use, still waits.
 * @param {PwLocator} l
 */
async function reactsToPointer(l) {
  const caretOnly = await l.evaluate((el) => {
    const text = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|email|password|search|tel|url|number)$/.test(el.type));
    const editable = text ? !(/** @type {HTMLInputElement} */ (el).readOnly) : el instanceof HTMLElement && el.isContentEditable;
    const popup = el.hasAttribute("aria-haspopup") || el.hasAttribute("aria-expanded") || el.getAttribute("role") === "combobox" || el.hasAttribute("list");
    return editable && !popup;
  });
  return !caretOnly;
}

/**
 * Runs in the page: what a receipt compares before and after an action. A closed popup still playing
 * its exit animation is not counted as a dialog.
 * @param {{ closedPopup: string, acting: { tag: string, attr: string, set: boolean } | undefined }} a
 */
function readView({ closedPopup, acting }) {
  if (acting) for (const el of document.getElementsByTagName(acting.tag)) acting.set ? el.setAttribute(acting.attr, "1") : el.removeAttribute(acting.attr);
  return {
    url: location.href,
    title: document.title,
    dialogs: [...document.querySelectorAll("[role=dialog], [role=alertdialog], dialog[open]")].filter((e) => e.checkVisibility() && !e.closest(closedPopup)).length,
  };
}

/** The viewport point at the centre of the one element `l` matches. @param {PwLocator} l @returns {Promise<Point | null>} */
async function centre(l) {
  const box = await l.boundingBox({ timeout: VIEW_TIMEOUT });
  return box && { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/** A failed call's outcome on the timeline: a stable code, never the message, which can quote the page. @param {unknown} e */
function outcomeOf(e) {
  if (e instanceof BatonError) return e.code;
  if (e instanceof StaleRefError) return "stale-ref";
  if (e instanceof SelectorSyntaxError) return "selector-syntax";
  if (e instanceof Error && (e.name === "TimeoutError" || /^no .* within \d+(?:\.\d+)? ms/.test(e.message))) return "timeout";
  return "error";
}

/** @template T @param {Promise<T>} p @param {number} ms @param {string} what @returns {Promise<T>} */
function withTimeout(p, ms, what) {
  /** @type {NodeJS.Timeout | undefined} */
  let t;
  return Promise.race([p, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`no ${what} within ${ms} ms`)), ms)))]).finally(() =>
    clearTimeout(t),
  );
}

/**
 * Runs `expression` in the documents the page shows now: the top one over the page's session, and each
 * iframe's through Playwright, which also reaches the ones in other processes. One that does not answer
 * is skipped. @param {{ pw: PwPage, cdp: CDPSession }} b @param {string} expression
 */
async function inCurrentDocuments(b, expression) {
  const answer = (/** @type {Promise<unknown>} */ p) => withTimeout(p, VIEW_TIMEOUT, "answer from the page").catch(() => {});
  const iframes = b.pw.frames().filter((f) => f !== b.pw.mainFrame());
  await Promise.all([answer(b.cdp.send("Runtime.evaluate", { expression })), ...iframes.map((f) => answer(f.evaluate(expression)))]);
}

/** An iframe's document: its time origin, which each new document in the frame changes. @param {PwFrame} frame */
async function frameDoc(frame) {
  return withTimeout(frame.evaluate(() => String(performance.timeOrigin)), VIEW_TIMEOUT, "frame").catch(() => undefined);
}

/**
 * Whether a used ref's frame still shows the document it was numbered in; a frame baton could not read
 * then or now never does. @param {{ pw: string, doc?: string }} r @param {Record<string, string>} frames
 */
function sameFrameDoc(r, frames) {
  const p = framePrefix(r.pw);
  return !p || (r.doc !== undefined && r.doc === frames[p]);
}

/**
 * What the elements `l` matches look like, read through handles: evaluateAll queries in the page's
 * main world, where Playwright's aria-ref engine knows no snapshot and a ref matches nothing
 * (measured: count 1, evaluateAll 0). @param {PwLocator} l @returns {Promise<import("./actionable.js").Candidates>}
 */
async function candidatesOf(l) {
  const [first, ...others] = await l.elementHandles();
  if (!first) return { count: 0, dialogOpen: false, candidates: [] };
  try {
    return await first.evaluate(readCandidates, others);
  } finally {
    for (const h of [first, ...others]) h.dispose().catch(() => {});
  }
}

/** The last lines of a Playwright error's call log, on one line. @param {string} msg */
function callLog(msg) {
  return msg.split("Call log:")[1]?.trim().split("\n").slice(-3).map((l) => l.trim()).join("; ");
}

/** Rewrites Playwright errors into one-round recovery instructions. @param {unknown} e @param {string} selector */
function friendly(e, selector) {
  if (!(e instanceof Error)) return e;
  const msg = e.message.replace(/\x1b\[[0-9;]*m/g, "");
  const strict = /strict mode violation: .*? resolved to (\d+) elements:\n([\s\S]*?)(?:\n\nCall log:|$)/.exec(msg);
  if (strict)
    return new Error(`selector "${selector}" matched ${strict[1]} elements:\n${strict[2].trimEnd()}\nMake the selector specific (a name, text, a ref from a new snapshot, or >> nth=N).`);
  const timeout = /Timeout (\d+(?:\.\d+)?)ms exceeded/.exec(msg);
  if (timeout) return notActionable(selector, Number(timeout[1]), undefined, callLog(msg));
  return e;
}

const TEXTUAL = /^(text\/|application\/(json|.*\+json|javascript|ecmascript|xml|.*\+xml|x-www-form-urlencoded)|image\/svg\+xml)/;

/**
 * A response body as text, cut at `max` characters, or why there is none.
 * @param {CDPSession} cdp @param {import("./inspect.js").NetworkEntry} entry @param {number} max
 * @returns {Promise<{ text: string, truncated: boolean } | string>}
 */
async function responseBody(cdp, entry, max) {
  if (!entry.done) return "The response has not finished, so there is no body yet";
  if (entry.failed) return "The request failed, so there is no body";
  /** @type {any} */
  let got;
  try {
    got = await cdp.send("Network.getResponseBody", { requestId: entry.requestId });
  } catch (e) {
    return `Chrome has no body for it (${String(/** @type {Error} */ (e).message).split("\n")[0]})`;
  }
  if (got.base64Encoded && !TEXTUAL.test(entry.mimeType)) return `The body is binary (${entry.mimeType || "unknown type"}, ${Buffer.byteLength(got.body, "base64")} bytes) and is not shown`;
  const text = got.base64Encoded ? Buffer.from(got.body, "base64").toString("utf8") : String(got.body);
  return { text: text.slice(0, max), truncated: text.length > max };
}

/**
 * Checks an inspection call's options at the agent's boundary, so a typo fails loudly instead of
 * filtering nothing. A spec is a list of allowed strings or a kind.
 * @param {string} call @param {object} options @param {Record<string, string[] | "number" | "count" | "boolean" | "string" | "strings" | "types">} spec
 */
function assertOptions(call, options, spec) {
  if (typeof options !== "object" || options === null) throw new Error(`${call}() takes an options object`);
  const kinds = {
    number: [(/** @type {unknown} */ v) => typeof v === "number", "a number"],
    count: [(/** @type {unknown} */ v) => Number.isInteger(v) && /** @type {number} */ (v) > 0, "a positive whole number"],
    boolean: [(/** @type {unknown} */ v) => typeof v === "boolean", "true or false"],
    string: [(/** @type {unknown} */ v) => typeof v === "string", "a string"],
    strings: [(/** @type {unknown} */ v) => Array.isArray(v) && v.every((x) => typeof x === "string"), "a list of selectors"],
    types: [(/** @type {unknown} */ v) => typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string")), "a resource type or a list of them"],
  };
  for (const [key, value] of Object.entries(options)) {
    const want = spec[key];
    if (!want) throw new Error(`${call}() has no option "${key}"; it takes ${Object.keys(spec).join(", ")}`);
    if (value === undefined) continue;
    const [ok, what] = Array.isArray(want) ? [(/** @type {unknown} */ v) => want.includes(/** @type {string} */ (v)), want.map((w) => JSON.stringify(w)).join(", ")] : kinds[want];
    if (!(/** @type {(v: unknown) => boolean} */ (ok))(value)) throw new Error(`${call}() option "${key}" must be ${what}`);
  }
}

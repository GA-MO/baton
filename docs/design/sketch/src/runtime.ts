// The agent-facing API: TaskSpace and Page, implemented over playwright-core's connectOverCDP.
// This is the deep module. Agents see ego-browser's surface; behind it sit Playwright's auto-waiting,
// strict locators and aria snapshots, plus ownb's policies: background windows, ref translation,
// leases, dialog quarantine, and receipts. No Playwright type appears in a public signature.

import type { Browser as PwBrowser, Page as PwPage } from "playwright-core";
import type { SpaceId, PageLabel, PageOrigin, Ownership, SpaceRecord, Lease } from "./store.ts";
import type { Ref } from "./refs.ts";

// ---------- values agents see ----------

export interface Receipt {
  /** Pages the action opened (target=_blank, window.open); already labeled in this space. */
  readonly popups: ReadonlyArray<{ readonly label: PageLabel }>;
  /** A JS dialog the action raised and that is still open. Handle with acceptDialog/dismissDialog. */
  readonly dialog?: { readonly type: "alert" | "confirm" | "prompt" | "beforeunload"; readonly message: string };
  /** Present when a ref came from an earlier invocation and was re-located (for transparency, not action). */
  readonly ref?: { readonly from: string; readonly to: string };
}

export interface TabInfo {
  readonly label?: PageLabel; // absent: unmanaged (human-opened in one of our windows); adopt() before use
  readonly page: Page | UnmanagedTab;
  readonly title: string;
  readonly url: string;
  readonly openedBy: PageOrigin | "unknown";
}

export interface UnmanagedTab {
  readonly kind: "unmanaged";
  readonly title: string;
  readonly url: string;
}

export interface SnapshotOptions {
  /** "viewport" (default, matches ego): drop nodes whose box is outside the viewport (uses boxes: true). */
  readonly scope?: "viewport" | "full_page" | "subtree";
  /** For scope "subtree": a ref ("@e12") or selector. */
  readonly root?: string;
  readonly depth?: number;
}

/** Structural subset of Playwright's Download; Playwright's object satisfies it without a wrapper. */
export interface DownloadHandle {
  url(): string;
  suggestedFilename(): string;
  saveAs(path: string): Promise<void>;
  path(): Promise<string>;
  failure(): Promise<string | null>;
  cancel(): Promise<void>;
  delete(): Promise<void>;
}

export interface FileChooserHandle {
  setFiles(paths: string | readonly string[]): Promise<Receipt>;
}

export interface FetchResult {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string; // empty when saveAs is used
}

export interface ActionOptions {
  readonly timeout?: number; // ms; default 10_000 for actions, 30_000 for navigation
  /** ego compatibility: accepted and ignored (no visible agent cursor in ownb). */
  readonly label?: string;
}

// ---------- the classes ----------

/**
 * One Node process's view of one task space. Holds the lease for its whole life.
 * State written on every mutation (newPage, close, adopt, snapshot) via store.saveSpace.
 */
export class TaskSpace {
  readonly spaceId: SpaceId;
  readonly name: string;
  get ownership(): Ownership {
    throw new Error("not implemented");
  }

  /** Internal. Agents get spaces from the taskSpace()/takeOverTaskSpace() globals. */
  constructor(ctx: RunContext, record: SpaceRecord, lease: Lease) {
    throw new Error("not implemented");
  }

  /** Synchronous: returns a handle; the target is resolved on first use. Throws on unknown label with the list of live labels. */
  page(label: PageLabel | string): Page {
    throw new Error("not implemented");
  }

  /** The page the human last focused in this space's windows (adopt it if unmanaged). */
  userPage(): Page | UnmanagedTab {
    throw new Error("not implemented");
  }

  async pages(): Promise<Page[]> {
    throw new Error("not implemented");
  }

  /** Every tab in this space's windows (Browser.getWindowForTarget), managed or not. */
  async tabs(): Promise<TabInfo[]> {
    throw new Error("not implemented");
  }

  /**
   * Target.createTarget({ url: "about:blank", newWindow: true, background: true, left, top, width: 1280, height: 800 })
   * on the browser session, then waits for Playwright's context "page" event for that targetId.
   * Never context.newPage(): Playwright's createTarget omits background and would raise Chrome.
   */
  async newPage(): Promise<Page> {
    throw new Error("not implemented");
  }

  async adopt(tab: UnmanagedTab | Page, options?: { as?: string }): Promise<Page> {
    throw new Error("not implemented");
  }

  /** Forget a page without closing it (returns it to the human). */
  async release(label: PageLabel | string): Promise<void> {
    throw new Error("not implemented");
  }

  /**
   * Marks the space "user". Does not raise the window unless { raise: true } (the only call in ownb that
   * may change macOS focus, and only because the agent explicitly asked). Prints which window to use.
   * After handOff, later actions in this script throw UserControlError (exit code 5).
   */
  async handOff(options?: { raise?: boolean; message?: string }): Promise<void> {
    throw new Error("not implemented");
  }

  /** Polls the space record until ownership returns to "agent" or the timeout passes. */
  async waitForControl(options?: { timeout?: number }): Promise<void> {
    throw new Error("not implemented");
  }

  /**
   * Closes agent- and popup-origin pages not in keep, releases adopted ones, deletes the space record when
   * nothing is kept, otherwise sets ownership "user". Idempotent: a second call is a no-op.
   */
  async finish(options?: { keep?: ReadonlyArray<PageLabel | string> }): Promise<void> {
    throw new Error("not implemented");
  }

  /** Browser-level CDP (Target.*, Browser.*). Escape hatch. */
  async cdp(method: string, params?: Record<string, unknown>): Promise<unknown> {
    throw new Error("not implemented");
  }
}

export class Page {
  readonly label: PageLabel;
  readonly spaceId: SpaceId;
  readonly openedBy: PageOrigin;
  readonly mouse: Mouse;
  readonly keyboard: Keyboard;

  constructor(space: TaskSpace, label: PageLabel, origin: PageOrigin) {
    throw new Error("not implemented");
  }

  // state and observation
  async url(): Promise<string> { throw new Error("not implemented"); }
  async title(): Promise<string> { throw new Error("not implemented"); }
  async info(): Promise<{ label: PageLabel; url: string; title: string; dialog?: Receipt["dialog"] }> {
    throw new Error("not implemented");
  }
  /** ariaSnapshot({ mode: "ai" }) -> describeSnapshot -> saved into the space record -> renderForAgent. */
  async snapshot(options?: SnapshotOptions): Promise<string> { throw new Error("not implemented"); }
  /** Page.captureScreenshot via Playwright; returns the absolute path written. */
  async screenshot(options: { path: string; fullPage?: boolean }): Promise<string> { throw new Error("not implemented"); }

  // navigation and waits
  async goto(url: string, options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle"; timeout?: number }): Promise<Receipt> {
    throw new Error("not implemented");
  }
  async reload(options?: { timeout?: number }): Promise<Receipt> { throw new Error("not implemented"); }
  async waitForURL(url: string | RegExp | ((u: string) => boolean), options?: { timeout?: number }): Promise<void> {
    throw new Error("not implemented");
  }
  async waitForSelector(selector: string, options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeout?: number }): Promise<void> {
    throw new Error("not implemented");
  }
  async waitForLoadState(state?: "load" | "domcontentloaded" | "networkidle", options?: { timeout?: number }): Promise<void> {
    throw new Error("not implemented");
  }
  async waitForFunction<A>(fn: string | ((arg: A) => unknown), arg?: A, options?: { timeout?: number; polling?: number }): Promise<unknown> {
    throw new Error("not implemented");
  }
  async waitForTimeout(ms: number): Promise<void> { throw new Error("not implemented"); }
  /** "popup" resolves to a labeled Page; "download" to a DownloadHandle; "dialog" to Receipt["dialog"]. */
  async waitForEvent(event: "popup", options?: { timeout?: number }): Promise<Page>;
  async waitForEvent(event: "download", options?: { timeout?: number }): Promise<DownloadHandle>;
  async waitForEvent(event: "dialog", options?: { timeout?: number }): Promise<NonNullable<Receipt["dialog"]>>;
  async waitForEvent(event: string, options?: { timeout?: number }): Promise<unknown> {
    throw new Error("not implemented");
  }

  // elements: every selector goes through locate(); Playwright auto-waits, scrolls, and enforces strictness
  async click(selector: string, options?: ActionOptions & { button?: "left" | "right" | "middle"; modifiers?: string[] }): Promise<Receipt> {
    throw new Error("not implemented");
  }
  async dblclick(selector: string, options?: ActionOptions): Promise<Receipt> { throw new Error("not implemented"); }
  async hover(selector: string, options?: ActionOptions): Promise<Receipt> { throw new Error("not implemented"); }
  async dragAndDrop(source: string, target: string, options?: ActionOptions): Promise<Receipt> { throw new Error("not implemented"); }
  /**
   * Playwright fill() focuses the element first, which is the fix for the Trello contenteditable pitfall
   * (keystrokes going to the board as shortcuts). Works in a background window: focus emulation is on.
   */
  async fill(selector: string, value: string, options?: ActionOptions): Promise<Receipt> { throw new Error("not implemented"); }
  async selectOption(
    selector: string,
    value: string | { value?: string; label?: string; index?: number } | ReadonlyArray<string | { value?: string; label?: string; index?: number }> | null,
    options?: ActionOptions,
  ): Promise<Receipt> {
    throw new Error("not implemented");
  }
  async focus(selector: string, options?: ActionOptions): Promise<void> { throw new Error("not implemented"); }
  async press(selector: string, key: string, options?: ActionOptions): Promise<Receipt> { throw new Error("not implemented"); }
  async setInputFiles(selector: string, paths: string | readonly string[], options?: ActionOptions): Promise<Receipt> {
    throw new Error("not implemented");
  }
  async waitForFileChooser(options?: { timeout?: number }): Promise<FileChooserHandle> { throw new Error("not implemented"); }
  async close(): Promise<void> { throw new Error("not implemented"); }

  // dialogs
  async acceptDialog(promptText?: string): Promise<void> { throw new Error("not implemented"); }
  async dismissDialog(): Promise<void> { throw new Error("not implemented"); }

  // page code and protocols
  async evaluate<A, R>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R> { throw new Error("not implemented"); }
  /** window.fetch inside the page (cookies, CORS, service workers apply). saveAs writes bytes without text decoding. */
  async fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number; saveAs?: string }): Promise<FetchResult> {
    throw new Error("not implemented");
  }
  /** Page-level CDP via a lazily created CDPSession. Raw CDP may invalidate refs; documented in SKILL.md. */
  async cdp(method: string, params?: Record<string, unknown>): Promise<unknown> { throw new Error("not implemented"); }
  /** Buffered console/pageerror/requestfailed events since the page was bound in this process; clears the buffer. */
  async events(): Promise<ReadonlyArray<{ type: string; text: string; at: number }>> { throw new Error("not implemented"); }
}

export interface Mouse {
  click(x: number, y: number, options?: { button?: "left" | "right" | "middle"; clickCount?: number; label?: string }): Promise<Receipt>;
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  down(options?: { button?: "left" | "right" | "middle" }): Promise<void>;
  up(options?: { button?: "left" | "right" | "middle" }): Promise<void>;
  wheel(dx: number, dy: number, options?: { label?: string }): Promise<void>;
}

export interface Keyboard {
  down(key: string): Promise<void>;
  up(key: string): Promise<void>;
  press(key: string): Promise<void>;
  type(text: string, options?: { delay?: number }): Promise<void>;
  insertText(text: string): Promise<void>;
  /**
   * Never the OS clipboard (that would touch the human's clipboard and need OS input). Dispatches a
   * synthetic ClipboardEvent("paste") with a DataTransfer carrying text/html into the focused element,
   * falling back to Input.insertText for plain text.
   */
  paste(content: string | { text: string; html?: string }): Promise<void>;
}

export class UserControlError extends Error {}
export class StaleRefError extends Error {}

// ---------- per-process context shared by every TaskSpace in one run ----------

/**
 * Built once by run.ts. Holds the single Playwright connection and the policies that apply to every page,
 * including pages that are not ours.
 */
export interface RunContext {
  readonly browser: PwBrowser;
  /** Random per process; stamps RefTables so same-process refs skip translation. */
  readonly processNonce: string;
  /** targetId <-> Playwright Page, filled lazily (one Target.getTargetInfo per page; measured ~1 ms each). */
  pageForTarget(targetId: string): Promise<PwPage | undefined>;
  targetForPage(page: PwPage): Promise<string>;
}

/**
 * Dialog quarantine: Playwright auto-dismisses dialogs on any page without a "dialog" listener, and
 * connectOverCDP attaches to every tab, including the human's. Register a no-op listener on every page that
 * is not ours (and on pages created later via context "page"), so their dialogs stay for the human.
 * For our pages, the listener records the dialog into the next Receipt and leaves it open.
 */
export function installDialogQuarantine(ctx: RunContext, ours: (page: PwPage) => boolean): void {
  throw new Error("not implemented");
}

/**
 * Resolves an agent selector to a Playwright Locator. For refs: look up the page's RefTable; if it was
 * taken by another process, take one hidden ariaSnapshot (measured 4-6 ms on normal pages, 166 ms on a
 * 460 KB tree) and translateRef(); then return locator(`aria-ref=${ref}`). Stale -> StaleRefError.
 * Strict-mode violations are rethrown as "matched N elements:" with Playwright's candidate list.
 */
export function locate(page: Page, selector: string): Promise<unknown /* playwright Locator, internal */> {
  throw new Error("not implemented");
}

export type { Ref };

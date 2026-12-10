// @ts-check

import { BatonError } from "./errors.js";
import { CLOSED_POPUP } from "./popup.js";

/**
 * @typedef {{ value: string, label: string, disabled: boolean }} NativeOption
 * @typedef {{ shown: boolean, kind: "select", multiple: boolean, options: NativeOption[] }} NativeSelect
 * @typedef {NativeSelect | { shown: boolean, kind: "trigger" | "list" | "other" }} Target
 * @typedef {string | { value?: string, label?: string, index?: number }} SelectItem
 * @typedef {SelectItem | SelectItem[] | null} SelectValue
 */

const SHOWN_OPTIONS = 30;
const NOTHING_SENT = "Nothing was sent to the page.";

/** Playwright's normalizeWhiteSpace, which its selectOptions and getByText match labels with. @param {string} s */
const norm = (s) => s.replace(/[\u200b\u00ad]/g, "").trim().replace(/\s+/g, " ");

/** @param {string[]} labels */
const optionList = (labels) => cut(labels.map((l) => JSON.stringify(norm(l))));

/** @param {string[]} shown */
function cut(shown) {
  const head = shown.slice(0, SHOWN_OPTIONS).join(", ");
  return shown.length > SHOWN_OPTIONS ? `${head} and ${shown.length - SHOWN_OPTIONS} more` : head;
}

/**
 * @param {string[]} labels @param {string} wanted @returns {{ index: number } | { problem: string }}
 */
export function pickOption(labels, wanted) {
  const w = norm(wanted);
  const lower = w.toLowerCase();
  const exact = labels.findIndex((l) => norm(l) === w);
  if (exact !== -1) return { index: exact };
  const folded = labels.findIndex((l) => norm(l).toLowerCase() === lower);
  if (folded !== -1) return { index: folded };
  const partial = labels.flatMap((l, i) => (norm(l).toLowerCase().includes(lower) ? [i] : []));
  if (partial.length === 1) return { index: partial[0] };
  if (labels.length === 0) return { problem: `the list shows no options` };
  if (partial.length > 1) return { problem: `"${w}" matches ${partial.length} options (${optionList(partial.map((i) => labels[i]))}); give the full name` };
  return { problem: `no option "${w}". Options: ${optionList(labels)}` };
}

/** @param {unknown} value @returns {asserts value is SelectValue} */
export function assertSelectValue(value) {
  if (value === null || isItem(value)) return;
  if (Array.isArray(value) && value.every(isItem)) return;
  const shown = typeof value === "string" ? JSON.stringify(value) : Array.isArray(value) ? "an array with an item that is not one" : typeof value === "object" ? JSON.stringify(value) : String(value);
  throw new Error(`selectOption() takes an option's value or name ("Paid"), { label }, { value }, { index }, an array of them or null, not ${shown}`);
}

/** @param {unknown} v */
function isItem(v) {
  if (typeof v === "string") return true;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const o = /** @type {Record<string, unknown>} */ (v);
  const keys = Object.keys(o);
  if (keys.length === 0 || keys.some((k) => !["value", "label", "index"].includes(k))) return false;
  if ("value" in o && typeof o.value !== "string") return false;
  if ("label" in o && typeof o.label !== "string") return false;
  return !("index" in o) || (Number.isInteger(o.index) && /** @type {number} */ (o.index) >= 0);
}

/** Playwright's rule for an option a selectOption() item names. @param {NativeOption} o @param {number} i @param {SelectItem} item */
const names = (o, i, item) =>
  typeof item === "string"
    ? o.value === item || norm(o.label) === norm(item)
    : (item.value === undefined || o.value === item.value) && (item.label === undefined || norm(o.label) === norm(item.label)) && (item.index === undefined || i === item.index);

/** @param {SelectValue} value @returns {SelectItem[]} */
const itemsOf = (value) => (value === null ? [] : Array.isArray(value) ? value : [value]);

/**
 * @param {NativeOption[]} options @param {SelectValue} value @returns {SelectItem[]}
 */
export function missingNative(options, value, multiple = false) {
  const items = itemsOf(value);
  const missing = items.filter((item) => !options.some((o, i) => names(o, i, item)));
  return !multiple && missing.length < items.length ? [] : missing;
}

/**
 * The disabled option Playwright would stop at: it walks the options in order and takes the first
 * one named (each one named, for a <select multiple>).
 * @param {NativeOption[]} options @param {SelectValue} value @returns {NativeOption | undefined}
 */
export function disabledNative(options, value, multiple = false) {
  let items = itemsOf(value);
  for (const [i, o] of options.entries()) {
    if (!items.some((item) => names(o, i, item))) continue;
    if (o.disabled) return o;
    if (!multiple) return undefined;
    items = items.filter((item) => !names(o, i, item));
  }
  return undefined;
}

const LATE_OPTIONS_MS = 500;
const LATE_POLL_MS = 100;

/**
 * The items a <select> still lacks, and the disabled option it would stop at, after `grace` ms, for
 * options a fetch adds or enables after the last action settled. A <select> with no options is left
 * to Playwright, which waits for them. `read` gets the ms left, 0 for no limit.
 * @param {NativeSelect} first @param {(timeout: number) => Promise<Target>} read @param {SelectValue} value
 * @returns {Promise<{ select: NativeSelect, missing: SelectItem[], disabled: NativeOption | undefined }>}
 */
export async function waitForOptions(first, read, value, grace = LATE_OPTIONS_MS) {
  const until = Date.now() + grace;
  for (let select = first; ; ) {
    const empty = select.options.length === 0;
    const missing = empty ? [] : missingNative(select.options, value, select.multiple);
    const disabled = empty || missing.length > 0 ? undefined : disabledNative(select.options, value, select.multiple);
    if ((missing.length === 0 && !disabled) || Date.now() >= until) return { select, missing, disabled };
    await new Promise((r) => setTimeout(r, LATE_POLL_MS));
    const left = until - Date.now();
    const now = await read(Number.isFinite(left) ? Math.max(1, left) : 0).catch(() => undefined);
    if (now?.kind !== "select") return { select, missing, disabled };
    select = now;
  }
}

/** @param {string} selector @param {NativeOption[]} options @param {SelectItem[]} missing */
export function noNativeOption(selector, options, missing) {
  const asked = missing.map((m) => JSON.stringify(m)).join(", ");
  const names = options.map((o) => JSON.stringify(norm(o.label)) + (o.value === o.label ? "" : ` (value ${JSON.stringify(o.value)})`));
  const have = options.length === 0 ? "It has no options" : `Options: ${cut(names)}`;
  return new BatonError("not-actionable", `no option ${asked} in the <select> "${selector}". ${have}. ${NOTHING_SENT}`);
}

/** @param {string} selector @param {NativeOption} option */
export function disabledOption(selector, option) {
  return new BatonError(
    "not-actionable",
    `the option ${JSON.stringify(norm(option.label))} in the <select> "${selector}" is disabled. Choose another option, or first do what the page needs to enable it. ${NOTHING_SENT}`,
  );
}

/** @param {string} selector @param {string} what */
export function notADropdown(selector, what) {
  return new BatonError(
    "not-actionable",
    `selectOption() needs a dropdown, and "${selector}" is ${what}, not a <select>, a combobox or a list of options. ` +
      `If clicking it opens a list, click it, then click the option. ${NOTHING_SENT}`,
  );
}

/**
 * Runs in the page on the element selectOption() was given.
 * @param {Element} el @returns {Target}
 */
export function readTarget(el) {
  const box = el.getBoundingClientRect();
  const shown = el.checkVisibility({ visibilityProperty: true }) && box.width > 0 && box.height > 0;
  const control = el.matches("input, textarea, button, select, a, [role=link], [role=button], [role=checkbox], [role=radio], [contenteditable]") ? el : el.closest("label")?.control ?? el;
  /**
   * Playwright's rule: the nearest aria-disabled decides. Up to the <select> only: aria-disabled on
   * the <select> or above it disables the whole control, which Playwright waits on like `disabled`.
   * @param {Element} o
   */
  const ariaDisabled = (o) => {
    for (let e = /** @type {Element | null} */ (o); e && e !== control; e = e.parentElement ?? (e.parentNode instanceof ShadowRoot ? e.parentNode.host : null)) {
      const v = (e.getAttribute("aria-disabled") ?? "").toLowerCase();
      if (v === "true" || v === "false") return v === "true";
    }
    return false;
  };
  if (control instanceof HTMLSelectElement) return { shown, kind: "select", multiple: control.multiple, options: [...control.options].map((o) => ({ value: o.value, label: o.label, disabled: o.disabled || (o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled) || ariaDisabled(o) })) };
  if (control.closest("[role=listbox], [role=option]")) return { shown, kind: "list" };
  if (control.closest("[role=combobox], [aria-haspopup=listbox]")) return { shown, kind: "trigger" };
  return { shown, kind: "other" };
}

const TAKE_MS = 2_000;
const FILTER_MS = 1_000;
const OPEN_ANIMATION_MS = 1_000;
/** A list that just opened may not listen for Escape yet (Radix adds its listener after mounting). */
const CLOSE_MS = 300;

/**
 * @typedef {import("playwright-core").Locator} PwLocator
 * @typedef {import("playwright-core").Frame} PwFrame
 * @typedef {import("playwright-core").ElementHandle<Element>} Handle
 * @typedef {{ id: string } | { only: true } | { several: number }} ListAt
 * @typedef {{ selected: string, unchanged?: true, confirmed?: false, navigating?: true }} Picked
 * @typedef {{ control: PwLocator, kind: "trigger" | "list", value: SelectValue, selector: string, timeout: number, open: () => Promise<void> }} Choice
 */

/** @param {string} selector @param {SelectValue} value */
function optionName(selector, value) {
  const name = typeof value === "string" ? value : value !== null && !Array.isArray(value) && Object.keys(value).length === 1 ? value.label : undefined;
  if (name !== undefined && norm(name) !== "") return norm(name);
  throw new BatonError(
    "not-actionable",
    `"${selector}" is a custom dropdown, which takes one option, by its name, as in selectOption("${selector}", "Paid") or { label: "Paid" }, not ${JSON.stringify(value)}. ${NOTHING_SENT}`,
  );
}

/**
 * An option it already shows is not clicked, since a second click clears it in shadcn's combobox.
 * @param {Choice} c @returns {Promise<Picked>}
 */
export async function chooseOption(c) {
  const name = optionName(c.selector, c.value);
  /** @type {import("playwright-core").JSHandle[]} */
  const held = [];
  const hold = async (/** @type {Promise<import("playwright-core").JSHandle>} */ p) => {
    const h = await p;
    held.push(h);
    return h;
  };
  try {
    const given = /** @type {Handle} */ (await hold(c.control.elementHandle({ timeout: c.timeout })));
    const frame = /** @type {PwFrame} */ (await given.ownerFrame());
    const control = await hold(frame.evaluateHandle(inPage, { closedPopup: CLOSED_POPUP, op: "control", el: given, kind: c.kind }));
    const page = (/** @type {Record<string, unknown>} */ arg) => frame.evaluate(inPage, { closedPopup: CLOSED_POPUP, ...arg, el: control });
    const wait = (/** @type {Record<string, unknown>} */ arg, /** @type {number} */ timeout) =>
      frame.waitForFunction(inPage, { closedPopup: CLOSED_POPUP, ...arg, el: control }, { timeout, polling: "raf" }).then((h) => (held.push(h), h.jsonValue()));
    let opened = false;
    if (c.kind === "trigger" && !(await page({ op: "isOpen" }))) {
      await c.open();
      opened = true;
    }
    /** A second Escape only while the button still says expanded: the first one went unheard. */
    const close = async () => {
      if (!opened || !(await page({ op: "isOpen" }))) return;
      for (let i = 0; i < 2; i++) {
        await frame.page().keyboard.press("Escape");
        if (await wait({ op: "isClosed" }, CLOSE_MS).then(() => true, () => false)) return;
        if (!(await page({ op: "expanded" }))) return;
      }
    };
    const nothing = opened ? "Baton closed the list it opened; nothing" : "Nothing";
    /** @type {ListAt} */
    const at = await wait({ op: "listAt" }, c.timeout).catch(async (e) => {
      if (!(e instanceof Error && e.name === "TimeoutError")) throw e;
      await close();
      throw new BatonError("not-selected", `clicked "${c.selector}" to open its list, but no options showed within ${c.timeout} ms. Take a snapshot before trying again.`);
    });
    if ("several" in at) {
      await close();
      throw new BatonError("not-actionable", `"${c.selector}" names no list of its own (no aria-controls), and ${at.several} lists show, so Baton cannot tell which is its: click it, then click the option. ${nothing} was chosen.`);
    }
    const listRoot = async () => (await hold(frame.evaluateHandle(inPage, { closedPopup: CLOSED_POPUP, op: "root", el: control, at }))).asElement();
    const opening = await listRoot();
    if (!opening) throw new BatonError("not-selected", `the list of "${c.selector}" closed before Baton could read it. Take a snapshot before trying again.`);
    let root = opening;
    const inList = (/** @type {Record<string, unknown>} */ arg) => page({ ...arg, root });

    let labels = /** @type {string[]} */ (await inList({ op: "labels" }));
    let pick = pickOption(labels, name);
    let restore = async () => {};
    const giveUp = async (/** @type {unknown} */ e) => {
      await restore().catch(() => {});
      await close().catch(() => {});
      return e;
    };
    /** @type {Handle} */
    let option;
    /** @type {import("playwright-core").JSHandle} */
    let owner;
    let selected;
    try {
      if ("problem" in pick) {
        const box = (await hold(frame.evaluateHandle(inPage, { closedPopup: CLOSED_POPUP, op: "searchBox", el: control, root }))).asElement();
        if (box) {
          const before = await box.inputValue();
          restore = async () => box.fill(before, { timeout: c.timeout });
          await box.fill(name, { timeout: c.timeout });
          await wait({ op: "shows", at, name }, FILTER_MS).catch(() => {});
          const filtered = await listRoot();
          if (filtered) root = filtered;
          labels = filtered ? /** @type {string[]} */ (await inList({ op: "labels" })) : [];
          pick = labels.length === 0 ? { problem: `no option "${name}": typing it in the search box left no options` } : pickOption(labels, name);
        }
      }
      if ("problem" in pick) throw new BatonError("not-actionable", `In the list of "${c.selector}": ${pick.problem}. ${nothing} was chosen.`);
      selected = norm(labels[pick.index]);
      const found = (await hold(frame.evaluateHandle(inPage, { closedPopup: CLOSED_POPUP, op: "option", el: control, root, name: selected }))).asElement();
      if (!found) throw new BatonError("not-actionable", `the list of "${c.selector}" changed while Baton read it, and "${selected}" is gone from it. ${nothing} was chosen; take a snapshot before trying again.`);
      option = found;
      owner = await hold(frame.evaluateHandle(inPage, { closedPopup: CLOSED_POPUP, op: "owner", el: control, root, kind: c.kind }));
      if (await inList({ op: "showsChosen", option, owner, name: selected })) {
        await giveUp(undefined);
        return { selected, unchanged: true };
      }
      await wait({ op: "openAnimationDone", root }, OPEN_ANIMATION_MS).catch(() => {});
    } catch (e) {
      throw await giveUp(e);
    }
    const was = await inList({ op: "ownerText", owner });
    const pg = frame.page();
    /** @type {(f: PwFrame) => void} */
    let left = () => {};
    /** @type {Promise<"closed">} */
    const gone = new Promise((resolve) => {
      left = (f) => {
        if (f === frame) control.evaluate(() => 1).catch(() => resolve("closed"));
      };
    });
    pg.on("framenavigated", left);
    pg.on("framedetached", left);
    /** @type {"chosen" | "shown" | "closed" | undefined} */
    let done;
    try {
      /** Playwright logs "click action done" once the click landed, then waits for the navigation it started. */
      const landed = await option.click({ timeout: c.timeout }).then(
        () => true,
        async (e) => {
          if (!(e instanceof Error && (e.name === "TimeoutError" || /not attached to the DOM/.test(e.message)))) throw e;
          if (/- click action done/.test(e.message)) return false;
          await giveUp(undefined);
          throw new BatonError("not-actionable", `${opened ? "opened the list of" : "in the list of"} "${c.selector}", Baton could not click "${selected}" (${firstLine(e)}). ${nothing} was chosen; take a snapshot before trying again.`);
        },
      );
      if (!landed) return { selected, confirmed: false, navigating: true };
      const taken = wait({ op: "taken", root, option, owner, name: selected, was }, TAKE_MS).catch((e) => {
        if (e instanceof Error && e.name === "TimeoutError") return undefined;
        if (/Execution context was destroyed|detached/.test(String(e?.message))) return "closed";
        throw e;
      });
      done = await Promise.race([taken, gone]);
    } finally {
      pg.off("framenavigated", left);
      pg.off("framedetached", left);
    }
    if (!done)
      throw new BatonError(
        "not-selected",
        `clicked "${selected}" in the list of "${c.selector}", but after ${TAKE_MS} ms the list is still open and "${selected}" is not marked chosen. Take a snapshot before trying again.`,
      );
    return done === "closed" ? { selected, confirmed: false } : { selected };
  } finally {
    for (const h of held) h.dispose().catch(() => {});
  }
}

/** @param {unknown} e */
const firstLine = (e) => (e instanceof Error ? e.message : String(e)).replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0];

/**
 * @param {{ op: string, closedPopup: string, el: Element, root?: Element, at?: ListAt, option?: Element, owner?: Element | null, name?: string, was?: string, kind?: string }} a
 */
function inPage(a) {
  const TRIGGER = "[role=combobox], [aria-haspopup=listbox]";
  const flat = (/** @type {string} */ s) => s.replace(/[\u200b\u00ad]/g, "").trim().replace(/\s+/g, " ");
  /** @param {Node} n @returns {string} */
  const shownText = (n) =>
    n.nodeType === Node.TEXT_NODE ? n.textContent ?? "" : n instanceof Element && n.getAttribute("aria-hidden") === "true" ? "" : [...n.childNodes].map(shownText).join("");
  const visible = (/** @type {Element} */ e) => e.isConnected && e.checkVisibility() && e.getBoundingClientRect().width > 0 && !e.closest(a.closedPopup);
  const options = (/** @type {Element} */ r) => [...r.querySelectorAll("[role=option]")].filter(visible);
  const isText = (/** @type {Element | null | undefined} */ e) => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement;
  const ids = (/** @type {Element} */ e) => `${e.getAttribute("aria-controls") ?? ""} ${e.getAttribute("aria-owns") ?? ""}`.split(/\s+/).filter(Boolean);
  const popupOf = (/** @type {Element} */ r) => r.closest("[cmdk-root], [data-radix-popper-content-wrapper], [role=dialog]");
  const searchBox = (/** @type {Element} */ r) => (isText(a.el) ? a.el : popupOf(r)?.querySelector("[cmdk-input], input[role=combobox], input[type=search]") ?? null);
  /** Chosen, not just highlighted: a list driven from a text box marks the highlighted option aria-selected (cmdk, downshift). */
  const chosen = (/** @type {Element} */ o, /** @type {Element} */ r) =>
    o.getAttribute("data-state") === "checked" || o.getAttribute("aria-checked") === "true" || (o.getAttribute("aria-selected") === "true" && !o.hasAttribute("cmdk-item") && !searchBox(r));
  const owned = () => ids(a.el).map((id) => document.getElementById(id)).find((e) => e !== null && options(e).length > 0);
  const ownerText = () => (a.owner ? flat(isText(a.owner) ? /** @type {HTMLInputElement} */ (a.owner).value : shownText(a.owner)) : "");
  const listOf = (/** @type {ListAt} */ at) => ("id" in at ? document.getElementById(at.id) : [...document.querySelectorAll("[role=listbox]")].find((l) => options(l).length > 0) ?? null);
  const root = /** @type {Element} */ (a.root);
  const name = flat(a.name ?? "");
  switch (a.op) {
    case "control": {
      const el = a.el.matches("input, textarea, button, select, a, [role=link], [role=button], [role=checkbox], [role=radio], [contenteditable]") ? a.el : a.el.closest("label")?.control ?? a.el;
      return a.kind === "trigger" ? el.closest(TRIGGER) ?? el : el;
    }
    case "isOpen":
      return a.el.getAttribute("aria-expanded") === "true" || owned() !== undefined;
    case "expanded":
      return a.el.getAttribute("aria-expanded") === "true";
    case "isClosed":
      return a.el.getAttribute("aria-expanded") !== "true" && owned() === undefined;
    case "listAt": {
      if (!a.el.closest("[role=listbox], [role=option]")) {
        const mine = owned();
        if (mine) return { id: mine.id };
        if (ids(a.el).length > 0) return null;
      } else {
        const list = a.el.closest("[role=listbox]");
        if (list?.id) return { id: list.id };
      }
      const lists = [...document.querySelectorAll("[role=listbox]")].filter((l) => options(l).length > 0);
      return lists.length === 0 ? null : lists.length === 1 ? { only: true } : { several: lists.length };
    }
    case "root":
      return listOf(/** @type {ListAt} */ (a.at));
    case "openAnimationDone":
      return (popupOf(root) ?? root).getAnimations({ subtree: true }).every((x) => x.playState !== "running" || x.effect?.getTiming().iterations === Infinity);
    case "labels":
      return options(root).map((o) => flat(shownText(o)));
    case "option":
      return options(root).find((o) => flat(shownText(o)) === name) ?? null;
    case "ownerText":
      return ownerText();
    case "searchBox":
      return searchBox(root);
    case "shows": {
      const list = listOf(/** @type {ListAt} */ (a.at));
      return list !== null && options(list).some((o) => flat(shownText(o)).toLowerCase().includes(name.toLowerCase()));
    }
    case "owner": {
      if (a.kind === "trigger" && !(isText(a.el) && popupOf(root)?.contains(a.el))) return a.el;
      const box = searchBox(root);
      for (let at = /** @type {Element | null} */ (root); at; at = at.parentElement) {
        if (!at.id) continue;
        const id = at.id;
        const c = [...document.querySelectorAll("[aria-controls], [aria-owns]")].find((x) => x !== box && !at.contains(x) && ids(x).includes(id));
        if (c) return c;
      }
      return null;
    }
    case "showsChosen": {
      const o = /** @type {Element} */ (a.option);
      const shows = a.owner && !isText(a.owner) && flat(shownText(a.owner)) === name;
      return chosen(o, root) || Boolean(shows);
    }
    case "taken": {
      const o = /** @type {Element} */ (a.option);
      const same = options(root).filter((x) => flat(shownText(x)) === name);
      if ((visible(o) && chosen(o, root)) || same.some((x) => chosen(x, root))) return "chosen";
      const closed = options(root).length === 0 || !root.isConnected || a.owner?.getAttribute("aria-expanded") === "false";
      if (!closed) return null;
      const shown = ownerText();
      return shown === name || (shown !== a.was && shown.includes(name)) ? "shown" : "closed";
    }
  }
  return null;
}

// @ts-check
// What the overlay's tag and next-step card call a step, in words a person reads: the agent's label,
// else the action on the element's name and role, as in Clicking “About” heading. A selector never
// shows. Pure.

import { SelectorSyntaxError, parseSelector, soleRef } from "./selectors.js";

/** @typedef {{ role?: string, name?: string }} Readable */

const ROLE_WORDS = /** @type {Record<string, string>} */ ({
  textbox: "field",
  searchbox: "search field",
  combobox: "menu",
  listbox: "list",
  menuitem: "menu item",
  menuitemcheckbox: "menu item",
  menuitemradio: "menu item",
  spinbutton: "number field",
  gridcell: "cell",
  columnheader: "column header",
  rowheader: "row header",
  listitem: "list item",
  img: "image",
});
/** Roles that say nothing to a person. */
const SILENT = new Set(["generic", "none", "presentation", "StaticText", "text", "group", "LineBreak"]);
const NAME_MAX = 40;

/**
 * The element a selector names, from its steps: a ref's role and name from the snapshot, else the last
 * role locator or text step. Null when the selector says nothing a person could read, as #save or xpath.
 * @param {string} selector @param {(ref: string) => { role: string, name?: string } | undefined} refEntry
 * @returns {Readable | null}
 */
export function readableTarget(selector, refEntry) {
  let steps;
  try {
    steps = parseSelector(selector);
  } catch (e) {
    if (e instanceof SelectorSyntaxError) return null;
    throw e;
  }
  const ref = soleRef(steps);
  if (ref) {
    const entry = refEntry(ref);
    return entry ? tidy({ role: entry.role, name: entry.name }) : null;
  }
  for (const step of steps.toReversed()) {
    if (step.kind === "role") return tidy({ role: step.role, name: step.name });
    if (step.kind === "playwright") {
      const text = /^text=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(.+))$/.exec(step.selector);
      if (text) return tidy({ name: (text[1] ?? text[2] ?? text[3]).replace(/\\(.)/g, "$1") });
    }
  }
  return null;
}

/** @param {Readable} r @returns {Readable | null} */
function tidy({ role, name }) {
  const n = name?.replace(/\s+/g, " ").trim();
  const out = { ...(role && !SILENT.has(role) ? { role } : {}), ...(n ? { name: n } : {}) };
  return out.role || out.name ? out : null;
}

/** @param {Readable | null} r */
function spoken(r) {
  if (!r) return "";
  const role = r.role ? (ROLE_WORDS[r.role] ?? r.role) : "";
  if (!r.name) return role;
  const name = r.name.length > NAME_MAX ? `${r.name.slice(0, NAME_MAX - 1)}…` : r.name;
  return role ? `“${name}” ${role}` : `“${name}”`;
}

const DOING = /** @type {Record<string, string>} */ ({
  click: "Clicking",
  dblclick: "Double-clicking",
  hover: "Pointing at",
  drag: "Dragging",
  fill: "Filling in",
  select: "Choosing in",
  focus: "Focusing",
  press: "Pressing",
  upload: "Uploading to",
});

/** @param {string} action @param {string} [key] */
export function doingVerb(action, key) {
  return `${DOING[action] ?? action}${action === "press" && key ? ` ${key} in` : ""}`;
}

/** @param {string} action */
export function stepVerb(action) {
  return `${action.charAt(0).toUpperCase()}${action.slice(1)}`;
}

/** The tag over the step being taken. @param {string} action @param {string | undefined} label @param {Readable | null} target @param {string} [key] */
export function doingText(action, label, target, key) {
  if (label) return label;
  const what = spoken(target);
  return what ? `${doingVerb(action, key)} ${what}` : doingVerb(action, key);
}

/** The step a run did not take because the user had taken over. @param {string} action @param {string | undefined} label @param {Readable | null} target */
export function stepText(action, label, target) {
  if (label) return label;
  const what = spoken(target);
  return what ? `${stepVerb(action)} ${what}` : stepVerb(action);
}

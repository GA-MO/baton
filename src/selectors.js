// @ts-check
// The selector grammar agents type (ego-browser compatible), parsed once into a chain of steps. Pure.
// `A >> B` searches B inside what A matched, so `loc=role:dialog >> text=Rounds` finds the tab in the
// open dialog. Text, CSS, xpath and :has-text() are Playwright syntax and pass through as steps.

/**
 * @typedef {{ kind: "ref", ref: string }
 *   | { kind: "role", role: string, name?: string, exact: boolean }
 *   | { kind: "href", href: string }
 *   | { kind: "playwright", selector: string }
 *   | { kind: "nth", n: number }} Step
 */

export class SelectorSyntaxError extends Error {}

const EXAMPLES = "examples: @e12, text=Save, loc=role:button[name='Save'], #id, loc=role:dialog >> text=Save";

/** @param {string} input @returns {Step[]} a ref only ever comes first */
export function parseSelector(input) {
  const parts = splitChain(input);
  if (parts.some((p) => !p)) throw new SelectorSyntaxError(`empty selector in "${input}"; ${EXAMPLES}`);
  const steps = parts.map((p) => parseStep(p, input));
  if (steps.slice(1).some((s) => s.kind === "ref")) throw new SelectorSyntaxError(`"${input}": a ref can only start a selector, as in @e12 >> text=Save`);
  if (steps[0].kind === "nth") throw new SelectorSyntaxError(`"${input}": nth=N picks among the matches of the selector before it, as in text=Save >> nth=0`);
  return steps;
}

/** The ref when the whole selector is one ref. @param {Step[]} steps */
export function soleRef(steps) {
  return steps.length === 1 && steps[0].kind === "ref" ? steps[0].ref : undefined;
}

/** Splits at `>>` outside quotes and brackets. @param {string} input */
function splitChain(input) {
  /** @type {string[]} */
  const parts = [];
  let quote = "";
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === ">" && input[i + 1] === ">" && depth <= 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 2;
      i++;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

/** @param {string} s @param {string} input @returns {Step} */
function parseStep(s, input) {
  const nth = /^nth=(-1|\d+)$/.exec(s);
  if (nth) return { kind: "nth", n: Number(nth[1]) };
  const ref = /^(?:@|ref=)(?:(e?\d+)|(f\d+e\d+))$/.exec(s);
  if (ref) return { kind: "ref", ref: ref[2] ?? (ref[1].startsWith("e") ? ref[1] : `e${ref[1]}`) };
  if (/^(?:@|ref=)/.test(s)) throw new SelectorSyntaxError(`"${s}" is not a snapshot ref; refs look like @e12 or @f1e3`);
  if (s.startsWith("loc=role:")) return parseRole(s.slice("loc=role:".length), s);
  if (s.startsWith("loc=href:")) {
    const href = s.slice("loc=href:".length).trim();
    if (!href) throw new SelectorSyntaxError(`"${s}" needs a value, e.g. loc=href:/settings`);
    return { kind: "href", href };
  }
  if (s.startsWith("loc=css:")) return { kind: "playwright", selector: `css=${s.slice("loc=css:".length).trim()}` };
  if (s.startsWith("loc=")) throw new SelectorSyntaxError(`unknown locator "${s}" in "${input}"; use loc=role:, loc=href: or loc=css:`);
  return { kind: "playwright", selector: s };
}

/** "button", "button[name='Save']", "button[name*=\"Sav\"]" @param {string} body @param {string} input @returns {Step} */
function parseRole(body, input) {
  const m = /^([a-z]+)(?:\[name(\*?)=(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\])?$/.exec(body.trim());
  if (!m) throw new SelectorSyntaxError(`"${input}" is not a role locator; example: loc=role:button[name='Sign in'] or loc=role:link[name*='Sign']`);
  const raw = m[3] ?? m[4];
  if (raw === undefined) return { kind: "role", role: m[1], exact: false };
  return { kind: "role", role: m[1], name: raw.replace(/\\(.)/g, "$1"), exact: m[2] !== "*" };
}

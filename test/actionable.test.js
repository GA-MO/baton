// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { actionTimeout, isBlocked, notActionable } from "../src/actionable.js";
import { BatonError } from "../src/errors.js";

const el = (/** @type {Partial<import("../src/actionable.js").Candidate>} */ x) => ({ what: "<button>", visible: true, disabled: false, inViewport: true, inDialog: false, coveredBy: null, ...x });

// The benchmark's "element is not visible" said nothing about why the text matched something hidden.
test("a selector that matches only hidden elements says so and lists them", () => {
  const e = notActionable('text="Rounds" >> nth=0', 10000, { count: 1, dialogOpen: true, candidates: [el({ what: '<label> "Rounds Any"', visible: false })] });
  assert.ok(e instanceof BatonError && e.code === "not-actionable" && e.exit === 1);
  assert.match(e.message, /matches 1 element, which is hidden: <label> "Rounds Any"\. Selectors match visible elements only/);
  assert.match(e.message, /Nothing was sent to the page\.$/);
});

test("an element behind an open dialog names what covers it and how to scope to the dialog", () => {
  const e = notActionable("text=Rounds", 10000, {
    count: 3,
    dialogOpen: true,
    candidates: [el({ what: '<label> "Rounds Any"', visible: false }), el({ what: '<th> "Rounds"', coveredBy: "<div.overlay>" }), el({ what: '<button role=tab> "Rounds"', inDialog: true, disabled: true })],
  });
  assert.match(e.message, /<th> "Rounds" is covered by <div\.overlay>; <button role=tab> "Rounds" is disabled \(1 more match is hidden\)/);
  assert.match(e.message, /A dialog is open in front of the page: scope the selector to it, as in "loc=role:dialog >> text=Rounds"/);
});

test("with no dialog open, a covered or disabled element points at a snapshot instead", () => {
  const e = notActionable("#save", 2000, { count: 1, dialogOpen: false, candidates: [el({ what: '<button#save> "Save"', disabled: true })] });
  assert.match(e.message, /^no actionable element for "#save" within 2000 ms: <button#save> "Save" is disabled\. Take a snapshot/);
  assert.doesNotMatch(e.message, /loc=role:dialog/);
});

test("nothing matching, or a page that did not answer, still gives a usable error", () => {
  assert.match(notActionable("#gone", 10000, { count: 0, dialogOpen: false, candidates: [] }).message, /nothing on the page matches it/);
  assert.match(notActionable("#x", 10000, undefined, "waiting for locator('#x')").message, /within 10000 ms \(waiting for locator\('#x'\)\)\. Take a snapshot/);
});

test("only an element on screen that is covered or disabled, as the action counts it, is blocked", () => {
  const of = (/** @type {ReturnType<typeof el>[]} */ candidates) => ({ count: candidates.length, dialogOpen: false, candidates });
  const click = { covered: true, disabled: true };
  assert.equal(isBlocked(of([el({ coveredBy: "<div#banner>" })]), click), true);
  assert.equal(isBlocked(of([el({ disabled: true, inViewport: false })]), click), true, "disabled below the fold");
  assert.equal(isBlocked(of([el({ disabled: true })]), { covered: true }), false, "a hover does not need the element enabled");
  assert.equal(isBlocked(of([el({ coveredBy: "<div#banner>" })]), { disabled: true }), false, "fill does not hit-test");
  assert.equal(isBlocked(of([el({ visible: false, disabled: true })]), click), false, "a hidden element may be shown");
  assert.equal(isBlocked(of([]), click), false, "a missing element may be rendered");
  assert.equal(isBlocked(of([el({})]), click), false, "ready when baton looked: it moved or re-rendered");
});

test("an action's timeout is milliseconds from 0 to what Node's timers hold; anything else is refused with what was passed", () => {
  for (const ok of [0, 1.5, 300, 10_000, 2 ** 31 - 1]) assert.equal(actionTimeout("click", ok), ok);
  for (const [bad, shown] of /** @type {[unknown, string][]} */ ([[-5, "-5"], [1e12, "1000000000000"], ["abc", '"abc"'], ["500", '"500"'], [NaN, "NaN"], [Infinity, "Infinity"], [null, "null"], [{}, "[object Object]"]]))
    assert.throws(() => actionTimeout("click", bad), new RegExp(`^Error: click\\(\\) option "timeout" must be a number of milliseconds from 0 to 2147483647 \\(0 waits with no limit\\), not ${shown.replace(/[[\]]/g, "\\$&")}$`));
});

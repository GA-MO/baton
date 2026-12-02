// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { SelectorSyntaxError, parseSelector, soleRef } from "../src/selectors.js";

test("refs in every spelling agents type", () => {
  assert.deepEqual(parseSelector("@e12"), [{ kind: "ref", ref: "e12" }]);
  assert.deepEqual(parseSelector("ref=e12"), [{ kind: "ref", ref: "e12" }]);
  assert.deepEqual(parseSelector("@12"), [{ kind: "ref", ref: "e12" }]);
  assert.deepEqual(parseSelector("@f1e3"), [{ kind: "ref", ref: "f1e3" }]);
  assert.equal(soleRef(parseSelector("@e12")), "e12");
  assert.throws(() => parseSelector("@save"), SelectorSyntaxError);
});

test("role locators: exact, substring, no name, nth", () => {
  assert.deepEqual(parseSelector("loc=role:button[name='Sign in']"), [{ kind: "role", role: "button", name: "Sign in", exact: true }]);
  assert.deepEqual(parseSelector('loc=role:link[name*="Sign"]'), [{ kind: "role", role: "link", name: "Sign", exact: false }]);
  assert.deepEqual(parseSelector("loc=role:textbox"), [{ kind: "role", role: "textbox", exact: false }]);
  assert.deepEqual(parseSelector("loc=role:button[name='It\\'s'] >> nth=1"), [
    { kind: "role", role: "button", name: "It's", exact: true },
    { kind: "nth", n: 1 },
  ]);
  assert.throws(() => parseSelector("loc=role:button[label='x']"), SelectorSyntaxError);
});

test("href and css locators", () => {
  assert.deepEqual(parseSelector("loc=href:/settings >> nth=-1"), [{ kind: "href", href: "/settings" }, { kind: "nth", n: -1 }]);
  assert.deepEqual(parseSelector("loc=css:.row > a"), [{ kind: "playwright", selector: "css=.row > a" }]);
  assert.throws(() => parseSelector("loc=id:main"), SelectorSyntaxError);
});

test("Playwright-compatible forms pass through untouched", () => {
  for (const s of ["text=Save", 'text="Save changes"', "xpath=//button", 'button:has-text("Go")', "#main > .row"])
    assert.deepEqual(parseSelector(s), [{ kind: "playwright", selector: s }]);
});

// The benchmark's agent wrote `loc=role:dialog >> text="รอบการจัดส่ง" >> nth=0` to reach a tab in an
// open dialog and got "is not a role locator".
test("a chain scopes each step to the matches of the one before it", () => {
  assert.deepEqual(parseSelector('loc=role:dialog >> text="รอบการจัดส่ง" >> nth=0'), [
    { kind: "role", role: "dialog", exact: false },
    { kind: "playwright", selector: 'text="รอบการจัดส่ง"' },
    { kind: "nth", n: 0 },
  ]);
  assert.deepEqual(parseSelector("@e199 >> loc=role:tab[name='Rounds']"), [
    { kind: "ref", ref: "e199" },
    { kind: "role", role: "tab", name: "Rounds", exact: true },
  ]);
  assert.equal(soleRef(parseSelector("@e199 >> text=Rounds")), undefined);
});

test("a >> inside quotes or brackets is text, not a chain", () => {
  assert.deepEqual(parseSelector('text="a >> b"'), [{ kind: "playwright", selector: 'text="a >> b"' }]);
  assert.deepEqual(parseSelector("loc=role:button[name='Next >>']"), [{ kind: "role", role: "button", name: "Next >>", exact: true }]);
});

test("chains that cannot mean anything are refused", () => {
  assert.throws(() => parseSelector("text=Save >> @e12"), /a ref can only start a selector/);
  assert.throws(() => parseSelector("nth=0"), /picks among the matches/);
  assert.throws(() => parseSelector("loc=role:dialog >> "), /empty selector/);
  assert.throws(() => parseSelector(""), /empty selector/);
});

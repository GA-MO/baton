// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSelectValue, disabledNative, disabledOption, missingNative, noNativeOption, notADropdown, pickOption, waitForOptions } from "../src/dropdown.js";
import { BatonError } from "../src/errors.js";

const labels = ["Slide banner", "Popup", "Pop  art", "สถานะ ใช้งาน"];

test("an option is found by its exact name, then ignoring case and spacing, then as the one name containing it", () => {
  assert.deepEqual(pickOption(labels, "Popup"), { index: 1 });
  assert.deepEqual(pickOption(labels, " popup "), { index: 1 });
  assert.deepEqual(pickOption(labels, "pop art"), { index: 2 });
  assert.deepEqual(pickOption(labels, "slide"), { index: 0 });
  assert.deepEqual(pickOption(labels, "ใช้งาน"), { index: 3 });
  assert.deepEqual(pickOption(["Paid", "Unpaid"], "Paid"), { index: 0 });
  assert.deepEqual(pickOption(["เชียงใหม่", "กรุงเทพ\u200bมหานคร"], "กรุงเทพมหานคร"), { index: 1 }, "a zero-width space Thai pages put between words is not part of the name");
  assert.deepEqual(pickOption(["Infor\u00admatik", "Physik"], "Informatik"), { index: 0 });
});

test("a name that matches several options or none says so and lists the names", () => {
  assert.deepEqual(pickOption(labels, "pop"), { problem: '"pop" matches 2 options ("Popup", "Pop art"); give the full name' });
  assert.deepEqual(pickOption(labels, "zzz"), { problem: 'no option "zzz". Options: "Slide banner", "Popup", "Pop art", "สถานะ ใช้งาน"' });
  assert.deepEqual(pickOption([], "x"), { problem: "the list shows no options" });
  assert.ok("problem" in pickOption(labels, ""));
});

test("a long list is cut in the message, never in the search", () => {
  const many = Array.from({ length: 50 }, (_, i) => `Country ${i}`);
  assert.deepEqual(pickOption(many, "Country 49"), { index: 49 });
  const miss = pickOption(many, "Atlantis");
  assert.ok("problem" in miss && miss.problem.endsWith('"Country 29" and 20 more'));
});

test("selectOption takes what Playwright takes and refuses the rest before looking at the page", () => {
  for (const ok of ["Paid", "", { label: "Paid" }, { value: "th" }, { index: 0 }, { index: 1e6 }, { value: "a", label: "A" }, ["a", { index: 2 }], [], null]) assert.doesNotThrow(() => assertSelectValue(ok), JSON.stringify(ok));
  for (const [bad, shown] of /** @type {[unknown, string][]} */ ([
    [undefined, "undefined"],
    [5, "5"],
    [Number.NaN, "NaN"],
    [true, "true"],
    [{}, "{}"],
    [{ name: "Paid" }, '{"name":"Paid"}'],
    [{ index: -1 }, '{"index":-1}'],
    [{ index: 1.5 }, '{"index":1.5}'],
    [{ index: "2" }, '{"index":"2"}'],
    [{ label: 7 }, '{"label":7}'],
    [["a", 3], "an array with an item that is not one"],
    [[null], "an array with an item that is not one"],
  ]))
    assert.throws(() => assertSelectValue(bad), new RegExp(`selectOption\\(\\) takes an option's value or name .* not ${shown.replace(/[{}[\]().*+?^$|\\]/g, "\\$&")}$`));
});

test("a <select> value is matched as Playwright matches it, so only values no option has are missing", () => {
  const options = [
    { value: "", label: "Choose…", disabled: false },
    { value: "jp", label: "Japan", disabled: false },
    { value: "th", label: "Thailand", disabled: false },
  ];
  assert.deepEqual(missingNative(options, "th"), []);
  assert.deepEqual(missingNative(options, "Thailand"), []);
  assert.deepEqual(missingNative(options, ""), []);
  assert.deepEqual(missingNative(options, { label: "Japan" }), []);
  assert.deepEqual(missingNative(options, { index: 2 }), []);
  assert.deepEqual(missingNative(options, null), []);
  assert.deepEqual(missingNative(options, ["jp", "th"]), []);
  assert.deepEqual(missingNative([...options, { value: "vn", label: "Viet  Nam", disabled: false }], " Viet Nam\u200b"), []);
  assert.deepEqual(missingNative(options, { label: "Japan " }), []);
  assert.deepEqual(missingNative([{ value: "it", label: "Infor\u00admatik", disabled: false }], "Informatik"), [], "a soft hyphen is dropped, as Playwright drops it");
  assert.deepEqual(missingNative(options, "thailand"), ["thailand"]);
  assert.deepEqual(missingNative(options, "Durian"), ["Durian"]);
  assert.deepEqual(missingNative(options, { index: 3 }), [{ index: 3 }]);
  assert.deepEqual(missingNative(options, { value: "jp", label: "Thailand" }), [{ value: "jp", label: "Thailand" }]);
  assert.deepEqual(missingNative(options, ["jp", "Durian", "jp"], true), ["Durian"]);
  assert.deepEqual(missingNative(options, ["Durian", "jp"]), [], "a single <select> takes the first item that matches, as Playwright does");
  assert.deepEqual(missingNative(options, ["Durian", "Kiwi"]), ["Durian", "Kiwi"]);
});

/**
 * A <select> read that shows `later` from the `at`th read on. A label starting with "-" is disabled.
 * @param {string[]} first @param {string[]} later @param {number} at
 */
function reads(first, later, at) {
  let n = 0;
  const option = (/** @type {string} */ l) => ({ value: l.replace(/^-/, ""), label: l.replace(/^-/, ""), disabled: l.startsWith("-") });
  const target = (/** @type {string[]} */ labels) => ({ shown: true, kind: /** @type {const} */ ("select"), multiple: false, options: labels.map(option) });
  return { first: target(first), read: async (/** @type {number} */ _timeout) => target(++n >= at ? later : first), count: () => n };
}

test("an option a fetch adds just after the last action is waited for, briefly", async () => {
  const late = reads(["Bangkok"], ["Bangkok", "Chiang Mai"], 2);
  assert.deepEqual((await waitForOptions(late.first, late.read, "Chiang Mai")).missing, []);
  const never = reads(["Bangkok"], ["Bangkok"], 1);
  const t0 = Date.now();
  const r = await waitForOptions(never.first, never.read, "Durian");
  assert.deepEqual(r.missing, ["Durian"]);
  assert.ok(Date.now() - t0 >= 500 && Date.now() - t0 < 2500, `gave up after ${Date.now() - t0} ms`);
  const empty = reads([], [], 1);
  assert.deepEqual((await waitForOptions(empty.first, empty.read, "Bangkok")).missing, [], "an empty <select> is left to Playwright's own wait");
  assert.equal(empty.count(), 0);
});

test("an explicit timeout waits that long for a <select> option", async () => {
  const slow = reads(["Bangkok"], ["Bangkok", "Chiang Mai"], 9);
  assert.deepEqual((await waitForOptions(slow.first, slow.read, "Chiang Mai", 3000)).missing, []);
  const never = reads(["Bangkok"], ["Bangkok"], 1);
  const t0 = Date.now();
  assert.deepEqual((await waitForOptions(never.first, never.read, "Durian", 1200)).missing, ["Durian"]);
  assert.ok(Date.now() - t0 >= 1200, `gave up after ${Date.now() - t0} ms`);
  const noLimit = reads(["Bangkok"], ["Bangkok", "Chiang Mai"], 12);
  assert.deepEqual((await waitForOptions(noLimit.first, noLimit.read, "Chiang Mai", Infinity)).missing, [], "timeout 0, no limit, waits until the option comes");
});

test("a disabled <select> option is the one Playwright would stop at", () => {
  const options = [
    { value: "a", label: "Apple", disabled: false },
    { value: "b", label: "Banana", disabled: true },
    { value: "b2", label: "Banana", disabled: false },
    { value: "c", label: "Cherry", disabled: true },
  ];
  assert.equal(disabledNative(options, "Apple"), undefined);
  assert.equal(disabledNative(options, "Banana")?.value, "b", "the first option named decides, as in Playwright");
  assert.equal(disabledNative(options, "b2"), undefined);
  assert.equal(disabledNative(options, { index: 3 })?.value, "c");
  assert.equal(disabledNative(options, ["Apple", "Cherry"]), undefined, "a single <select> stops at the first option named");
  assert.equal(disabledNative(options, ["Apple", "Cherry"], true)?.value, "c");
  assert.equal(disabledNative(options, null), undefined);
  assert.equal(disabledNative(options, "Durian"), undefined);
  const e = disabledOption("#fruit", options[3]);
  assert.ok(e instanceof BatonError && e.code === "not-actionable");
  assert.equal(e.message, 'the option "Cherry" in the <select> "#fruit" is disabled. Choose another option, or first do what the page needs to enable it. Nothing was sent to the page.');
});

test("a disabled option is waited for like a late one, then reported", async () => {
  const enabled = reads(["Bangkok", "-Chiang Mai"], ["Bangkok", "Chiang Mai"], 2);
  assert.deepEqual(await waitForOptions(enabled.first, enabled.read, "Chiang Mai").then((r) => [r.missing, r.disabled]), [[], undefined]);
  const stays = reads(["Bangkok", "-Chiang Mai"], ["Bangkok", "-Chiang Mai"], 1);
  const t0 = Date.now();
  const r = await waitForOptions(stays.first, stays.read, "Chiang Mai");
  assert.equal(r.disabled?.label, "Chiang Mai");
  assert.ok(Date.now() - t0 < 2500, `answered after ${Date.now() - t0} ms`);
});

test("a <select> that leaves the page while Baton waits is answered from the last read", async () => {
  const first = reads(["Bangkok"], [], 1).first;
  let asked = -1;
  const r = await waitForOptions(first, async (timeout) => ((asked = timeout), Promise.reject(new Error("Timeout 400ms exceeded"))), "Durian");
  assert.deepEqual(r.missing, ["Durian"]);
  assert.ok(asked > 0 && asked <= 500, `read asked to wait ${asked} ms`);
});

test("a value missing from a <select> is not-actionable at once, with every option and its value", () => {
  const e = noNativeOption("#fruit", [{ value: "a", label: "Apple" }, { value: "Banana", label: "Banana" }], ["Durian"]);
  assert.ok(e instanceof BatonError && e.code === "not-actionable" && e.exit === 1);
  assert.equal(e.message, 'no option "Durian" in the <select> "#fruit". Options: "Apple" (value "a"), "Banana". Nothing was sent to the page.');
  assert.match(noNativeOption("#empty", [], [{ index: 0 }]).message, /^no option \{"index":0\} in the <select> "#empty"\. It has no options\./);
});

test("an element that is no dropdown is not-actionable and says to click it instead", () => {
  const e = notADropdown("@e7", '<button#save> "Save"');
  assert.equal(e.code, "not-actionable");
  assert.equal(e.message, 'selectOption() needs a dropdown, and "@e7" is <button#save> "Save", not a <select>, a combobox or a list of options. If clicking it opens a list, click it, then click the option. Nothing was sent to the page.');
});

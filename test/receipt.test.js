// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageChanges } from "../src/runtime.js";

const page = { url: "https://bo.example/#/subscription/search", title: "Back office", dialogs: 0 };

test("a drawer that opens without a URL change shows as a dialog count change", () => {
  assert.deepEqual(pageChanges(page, { ...page, dialogs: 1 }), { dialogs: { from: 0, to: 1 } });
});

test("URL and title changes are reported with both values", () => {
  const after = { url: "https://bo.example/#/subscription/42", title: "Subscription 42", dialogs: 0 };
  assert.deepEqual(pageChanges(page, after), {
    url: { from: page.url, to: after.url },
    title: { from: "Back office", to: "Subscription 42" },
  });
});

test("nothing changed, or the page did not answer: the receipt adds nothing", () => {
  assert.deepEqual(pageChanges(page, { ...page }), {});
  assert.deepEqual(pageChanges(page, undefined), {});
});

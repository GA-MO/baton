// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { help } from "../src/run.js";
import { Page } from "../src/runtime.js";

test('help("page") lists exactly the public Page methods', () => {
  const text = help("page");
  const pageLines = text.split("\n").filter((l) => !/^\s*(mouse|keyboard)\./.test(l)).join("\n");
  const listed = new Set([...pageLines.matchAll(/(?<![.\w])([a-z]\w*)\(/g)].map((m) => m[1]));
  const methods = Object.getOwnPropertyNames(Page.prototype).filter((n) => n !== "constructor" && !n.startsWith("_"));
  assert.deepEqual(methods.filter((m) => !listed.has(m)), [], "methods missing from help");
  assert.deepEqual([...listed].filter((m) => !methods.includes(m) && m !== "setFiles"), [], "help lists methods Page lacks");
  assert.match(text, /Every method returns a promise/);
});

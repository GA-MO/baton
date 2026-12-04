// @ts-check
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { WORDMARK_SVG, wordmarkSvg } from "../docs/images/wordmark-svg.js";

const ROOT = new URL("../", import.meta.url);
const README = readFileSync(new URL("README.md", ROOT), "utf8");
const IMAGE_LIMIT = 300 * 1024;

/** @param {string} markdown */
function githubAnchors(markdown) {
  const seen = new Map();
  const out = new Set();
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, "");
  for (const [, title] of prose.matchAll(/^#{1,6} +(.+?) *$/gm)) {
    const base = title.replace(/`/g, "").toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

/** @param {string} markdown */
function targets(markdown) {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, "");
  return [...prose.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)].map((m) => m[1] ?? m[2]);
}

test("the README's wordmark is the one baton help draws", () => {
  assert.equal(readFileSync(WORDMARK_SVG, "utf8"), wordmarkSvg(), "run node docs/images/wordmark-svg.js");
  assert.match(README, /src="docs\/images\/wordmark\.svg"/);
});

test("every link and anchor in the README opens", () => {
  const local = targets(README).filter((t) => !/^[a-z]+:/i.test(t));
  assert.ok(local.length > 10, `found only ${local.length} local links`);
  for (const target of local) {
    const [path, fragment] = target.split("#");
    const file = path === "" ? "README.md" : decodeURIComponent(path);
    assert.ok(existsSync(new URL(file, ROOT)), `${target}: ${file} is not in the repo`);
    if (fragment === undefined || !file.endsWith(".md")) continue;
    const headings = file === "README.md" ? githubAnchors(README) : githubAnchors(readFileSync(new URL(file, ROOT), "utf8"));
    assert.ok(headings.has(fragment), `${target}: no heading #${fragment} in ${file}`);
  }
});

test("the README's pictures are small enough to load on a phone", () => {
  const pictures = targets(README).filter((t) => t.startsWith("docs/images/"));
  for (const name of ["wordmark.svg", "agent-page.jpg", "doctor.jpg", "help.jpg"]) assert.ok(pictures.includes(`docs/images/${name}`), `the README shows docs/images/${name}`);
  for (const picture of pictures) {
    const size = statSync(new URL(picture, ROOT)).size;
    assert.ok(size <= IMAGE_LIMIT, `${picture} is ${Math.round(size / 1024)} KB, over ${IMAGE_LIMIT / 1024} KB`);
  }
});

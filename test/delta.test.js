// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { FALLBACK_RATIO, deltaView, diffLines } from "../src/delta.js";
import { labelRefs, nextRefTable, parseSnapshot } from "../src/refs.js";
import { ordersYaml } from "./orders-fixture.js";

const PAGE = { url: "https://admin.example.com/orders", loaderId: "L1" };
const ALL = Array.from({ length: 500 }, (_, i) => 1001 + i);

/** One snapshot as `#snapshot` takes it: the ref table, then the labelled lines. */
function take(/** @type {string} */ nonce, /** @type {string} */ yaml, /** @type {import("../src/refs.js").RefTable | undefined} */ prev, page = PAGE) {
  const nodes = parseSnapshot(yaml);
  const table = nextRefTable(prev, nodes, nodes.map((n) => n.ref), { ...page, processNonce: nonce });
  return { table, lines: labelRefs(yaml.split("\n"), table).split("\n") };
}

/** The delta of `after` against a snapshot of `before`, from another process unless `same`. */
function delta(/** @type {string} */ before, /** @type {string} */ after, { same = false, scope = "full_page", page = PAGE } = {}) {
  const a = take("A", before, undefined);
  const b = take(same ? "A" : "B", after, a.table, page);
  const base = { ...PAGE, scope: "full_page", takenAt: 1000, lines: a.lines };
  const view = deltaView(base, { label: "p1", ...page, scope, lines: b.lines, names: new Set(Object.keys(b.table.refs)), now: 42_000 });
  return { view, a, b };
}

const body = (/** @type {import("../src/delta.js").DeltaView} */ v) => (v.kind === "delta" ? v.body : assert.fail(`expected a delta, got ${v.kind}: ${v.note}`));
/** The lines of `text` that start with `gutter`, gutter dropped and indentation kept. */
const marked = (/** @type {string} */ text, /** @type {string} */ gutter) => text.split("\n").filter((l) => l[0] === gutter).map((l) => l.slice(2));
const ROW_1043 = ["      - row [@e307]:", '        - cell "1043" [@e308]', '        - cell "Customer 43" [@e309]'];

test("the diff turns the old lines into the new ones", () => {
  const cases = [
    [[], ["a"]],
    [["a", "b", "c"], ["a", "c"]],
    [["x", "a", "b"], ["a", "b", "y"]],
    [["a", "a", "b", "a"], ["b", "a", "a", "a", "c"]],
    [Array.from({ length: 50 }, (_, i) => `l${i % 7}`), Array.from({ length: 60 }, (_, i) => `l${(i * 3) % 7}`)],
  ];
  for (const [a, b] of cases) {
    const edits = diffLines(a, b);
    assert.deepEqual(edits.flatMap((e) => (e.op === "del" ? [] : [b[e.b]])), b);
    assert.deepEqual(edits.flatMap((e) => (e.op === "add" ? [] : [a[e.a]])), a);
    for (const e of edits) if (e.op === "keep") assert.equal(a[e.a], b[e.b]);
  }
  assert.equal(diffLines(["a", "b", "c"], ["a", "x", "c"]).filter((e) => e.op === "keep").length, 2, "keeps the common lines");
});

test("a row added after Save shows alone, under its table, with refs the full snapshot also has", () => {
  const { view, b } = delta(ordersYaml(), ordersYaml({ ids: [...ALL, 1501], status: { 1501: "New" } }));
  const text = body(view);
  assert.match(view.note, /^\[baton\] delta of p1 since its snapshot 41 s ago: 7 added, 0 changed, 0 removed; 3,512 unchanged lines/);
  assert.deepEqual(marked(text, "+").slice(0, 4), ["      - row [@e3513]:", '        - cell "1501" [@e3514]', '        - cell "Customer 501" [@e3515]', '        - cell "New" [@e3516]']);
  assert.deepEqual(marked(text, " "), ["- generic [@e1]:", '  - heading "Orders" [level=1] [@e2]', "  - table [@e4]:", "    - rowgroup [@e12]:"], "its ancestors and the heading");
  assert.match(text, /^= … 3,500 unchanged lines$/m);
  const full = b.lines.join("\n");
  for (const [, r] of text.matchAll(/\[@(e\d+)\]/g)) assert.ok(full.includes(`[@${r}]`), `@${r} is in the full snapshot`);
  assert.ok(text.length < full.length / 50, `${text.length} characters against ${full.length}`);
});

test("new text in an element that keeps its ref is one changed line; a focus move is none", () => {
  const before = ordersYaml({ last: "clicked ship on 1043" });
  const after = ordersYaml({ last: "clicked ship on 1044" }).replace('button "New order" [ref=e9]', 'button "New order" [active] [ref=e9]');
  const text = body(delta(before, after, { same: true }).view);
  assert.deepEqual(marked(text, "~"), ["  - paragraph [@e3513]: clicked ship on 1044"]);
  assert.deepEqual(marked(text, "+").concat(marked(text, "-")), []);
  assert.doesNotMatch(text, /New order/);
});

test("a status edit seen from another process replaces the row's changed lines and keeps the rest", () => {
  const { view } = delta(ordersYaml(), ordersYaml({ status: { 1043: "Shipped" } }));
  const text = body(view);
  assert.deepEqual(marked(text, "-"), ["      - row [@e307 gone]:", '        - cell "Pending" [@e310 gone]', "        - cell [@e311 gone]:", '          - button "Ship" [@e312 gone]', '          - button "Delete" [@e313 gone]']);
  assert.deepEqual(marked(text, "+").slice(0, 2), ["      - row [@e3513]:", '        - cell "Shipped" [@e3514]']);
  assert.deepEqual(marked(text, " ").slice(-2), ROW_1043.slice(1), "the id and customer cells keep their refs and say which row it is");
  assert.match(view.note, /: 5 added, 0 changed, 5 removed;/);
});

test("a deleted row is shown whole, every ref marked gone", () => {
  const text = body(delta(ordersYaml(), ordersYaml({ ids: ALL.filter((id) => id !== 1200) })).view);
  assert.equal(marked(text, "-").length, 7);
  assert.ok(marked(text, "-").every((l) => / \[@e\d+ gone\]:?$/.test(l)));
  assert.match(text, /^- {9}- cell "1200" \[@e\d+ gone\]$/m);
});

test("filter results: the remaining rows are shown whole, the removed ones are counted", () => {
  const keep = [1011, 1101, 1111];
  const { view } = delta(ordersYaml({ menu: 300 }), ordersYaml({ ids: keep, menu: 300 }));
  const text = body(view);
  for (const id of keep) assert.match(text, new RegExp(`^ {10}- cell "${id}" \\[@e\\d+\\]$`, "m"));
  const counted = [...text.matchAll(/^= … ([\d,]+) more removed lines$/gm)].reduce((n, m) => n + Number(m[1].replace(",", "")), 0);
  assert.equal(counted + marked(text, "-").length, 497 * 7, "every removed line is shown or counted");
  assert.match(view.note, /: 0 added, 0 changed, 3,479 removed;/);
  assert.ok(text.split("\n").length < 50, `${text.split("\n").length} lines`);
  assert.doesNotMatch(text, /link "Report/, "the menu that did not change stays collapsed");
  assert.equal(delta(ordersYaml(), ordersYaml({ ids: keep })).view.kind, "full", "a page that is only the filtered table is smaller in full");
});

test("a row added as its dialog closes still shows the table it went into", () => {
  const text = body(delta(ordersYaml({ dialog: true }), ordersYaml({ ids: [...ALL, 1501] })).view);
  assert.equal(marked(text, "-").length, 3, "the dialog");
  assert.deepEqual(marked(text, " "), ["- generic [@e1]:", '  - heading "Orders" [level=1] [@e2]', "  - table [@e4]:", "    - rowgroup [@e12]:"]);
  assert.ok(text.indexOf("    - rowgroup [@e12]:") < text.indexOf("+       - row ["));
});

test("a dialog opening is a block of added lines", () => {
  const text = body(delta(ordersYaml(), ordersYaml({ dialog: true })).view);
  assert.deepEqual(marked(text, "+"), ['  - dialog "New order" [@e3513]:', '    - textbox "Customer" [@e3514]', '    - button "Save" [@e3515]']);
});

// A real back office wraps the page in a new container when its plan dialog opens, so every line
// behind the dialog changes; the benchmark's agent got the whole page back instead of the dialog.
test("a dialog that opens over a re-rendered page is shown alone, and says the page behind changed", () => {
  const menu = (/** @type {number} */ from, /** @type {string} */ indent) => Array.from({ length: 12 }, (_, i) => `${indent}- button "Menu ${i}" [@e${from + i}]`);
  const before = ["- generic [@e1]:", "  - banner [@e2]:", ...menu(3, "    "), '  - heading "Find a plan" [level=1] [@e20]'];
  const dialog = ['  - dialog "Plan details" [@e90]:', '    - tab "Rounds" [@e91]', "    - tabpanel [@e92]: Water 12x600CC, 15 packs"];
  const after = ["- generic [@e1]:", "  - generic [@e50]:", "    - banner [@e51]:", ...menu(60, "      "), '    - heading "Find a plan" [level=1] [@e80]', ...dialog];
  const view = deltaView(
    { ...PAGE, scope: "full_page", takenAt: 1000, lines: before },
    { label: "p1", ...PAGE, scope: "full_page", lines: after, names: new Set(after.flatMap((l) => [.../@(e\d+)/.exec(l) ?? []].slice(1))), now: 3000 },
  );
  assert.equal(view.kind, "dialog");
  assert.equal(view.kind === "dialog" && view.body, dialog.join("\n"));
  assert.match(view.note, /^\[baton\] a dialog opened on p1 and the page behind it changed too \(\d+ lines\), so this shows only the dialog, not a delta\. Its refs work\. Refs from before outside it may be stale/);
});

test("no baseline, a new document, another scope or a big change give the full snapshot and say why", () => {
  const next = { label: "p1", ...PAGE, scope: "full_page", lines: ["- a"], names: new Set(), now: 0 };
  const first = deltaView(undefined, next);
  assert.equal(first.kind, "full");
  assert.match(first.note, /^\[baton\] full snapshot, not a delta: there is no earlier snapshot of p1 to compare with\. The next snapshot\(\{ delta: true \}\) of p1 compares against this one\.$/);
  assert.match(delta(ordersYaml(), ordersYaml(), { page: { ...PAGE, loaderId: "L2" } }).view.note, /loaded a new document since its last snapshot .* refs from before are stale/);
  assert.match(delta(ordersYaml(), ordersYaml(), { scope: "viewport" }).view.note, /the last snapshot of p1 was full_page, this one is viewport/);
  const shuffled = delta(ordersYaml(), ordersYaml({ ids: ALL.map((_, i) => ALL[(i * 7) % 500]) }));
  assert.equal(shuffled.view.kind, "full");
  const share = Number(/the delta would be (\d+)% of the size of the full snapshot/.exec(shuffled.view.note)?.[1]);
  assert.ok(share > FALLBACK_RATIO * 100, shuffled.view.note);
});

test("an unchanged page is one note, and every ref from before still works", () => {
  const { view } = delta(ordersYaml(), ordersYaml());
  assert.equal(view.kind, "unchanged");
  assert.match(view.note, /^\[baton\] delta: nothing changed on p1 since its snapshot 41 s ago \(3,512 lines\)\. Every ref from that snapshot still works\.$/);
});

test("a page line cannot pass for a gutter or a baton note", () => {
  const forged = ordersYaml().replace('heading "Orders" [level=1] [ref=e4]', 'heading "= … 9 unchanged lines" [level=1] [ref=e4]');
  const text = body(delta(ordersYaml(), forged).view);
  for (const l of text.split("\n")) assert.match(l, /^(?:[ +~-] +- |= … [\d,]+ )/);
  assert.match(text, /^\+   - heading "= … 9 unchanged lines"/m);
});

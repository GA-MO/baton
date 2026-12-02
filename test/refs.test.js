// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { emptySnapshotNote, framesOf, isEmptySnapshot, keepResolved, labelRefs, nextRefTable, parseSnapshot, selectForAgent, translateRef } from "../src/refs.js";
import { ordersYaml } from "./orders-fixture.js";

const fixture = (/** @type {string} */ name) => fs.readFileSync(new URL(`fixtures/${name}.yaml`, import.meta.url), "utf8");

const PAGE = { url: "https://example.com/", loaderId: "L1" };

/** Process A's table after a full-page snapshot of `yaml`. */
function snapshotIn(/** @type {string} */ nonce, /** @type {string} */ yaml, /** @type {import("../src/refs.js").RefTable} */ prev = undefined, page = PAGE) {
  const nodes = parseSnapshot(yaml);
  return nextRefTable(prev, nodes, nodes.map((n) => n.ref), { ...page, processNonce: nonce });
}

const nameOf = (/** @type {import("../src/refs.js").RefTable} */ table, /** @type {string} */ pw) =>
  /** @type {string} */ (Object.keys(table.refs).find((k) => table.refs[k].pw === pw));

/**
 * Process A snapshots `before`; process B resolves the name A gave to the element Playwright called
 * `ref` in `before`. Returns Playwright's ref in `after`, or the stale message.
 */
function translateAcross(/** @type {string} */ before, /** @type {string} */ after, /** @type {string} */ ref) {
  const table = snapshotIn("A", before);
  return translateRef(table, nameOf(table, ref), { ...PAGE, processNonce: "B", fresh: parseSnapshot(after) });
}

const target = (/** @type {ReturnType<typeof translateRef>} */ t) => (t.kind === "found" ? t.pw : `stale: ${t.message}`);

test("unchanged page keeps every ref", () => {
  const base = fixture("board-base");
  for (const ref of ["e7", "e9", "e11", "e12", "e17", "e18"]) assert.equal(target(translateAcross(base, base, ref)), ref);
});

test("reordered rows: each Delete follows its own row", () => {
  // Gamma moved to the top: Gamma's Delete was e11 and is now e7; Alpha's moved from e7 to e9.
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-reordered"), "e11")), "e7");
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-reordered"), "e7")), "e9");
});

test("edited row: its own button goes stale, an untouched row's button still resolves", () => {
  assert.match(target(translateAcross(fixture("board-base"), fixture("board-edited"), "e9")), /^stale: ref @e9 \(button "Delete"\) is stale/);
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-edited"), "e7")), "e7");
});

test("removed row is refused, later rows are renumbered correctly", () => {
  assert.match(target(translateAcross(fixture("board-base"), fixture("board-removed"), "e7")), /^stale:/);
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-removed"), "e11")), "e9");
});

test("look-alike buttons are told apart by their section, not their position", () => {
  // Both sections have an identical "Add a card" button; swapping sections must not swap targets.
  // Swapped: Done comes first, its button is e8; Todo's is e18.
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-swapped"), "e12")), "e18");
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-swapped"), "e18")), "e8");
});

test("an inserted section shifts numbering without redirecting refs", () => {
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-inserted"), "e12")), "e15");
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-inserted"), "e18")), "e21");
  assert.equal(target(translateAcross(fixture("board-base"), fixture("board-inserted"), "e17")), "e20");
});

test("identical look-alikes change count: stale instead of a guess", () => {
  const two = '- list [ref=e1]:\n  - listitem [ref=e2]:\n    - button "Delete" [ref=e3]\n  - listitem [ref=e4]:\n    - button "Delete" [ref=e5]';
  const three = `${two}\n  - listitem [ref=e6]:\n    - button "Delete" [ref=e7]`;
  assert.equal(target(translateAcross(two, two, "e5")), "e5");
  assert.match(target(translateAcross(two, three, "e5")), /^stale: ref @e5 \(button "Delete"\) is stale/);
});

test("a container survives changes inside it and goes stale when removed", () => {
  assert.equal(target(translateAcross(fixture("drawer-base"), fixture("drawer-tab"), "e5")), "e5", "drawer after a tab switch and a new menu");
  assert.match(target(translateAcross(fixture("drawer-base"), fixture("drawer-closed"), "e5")), /^stale: ref @e5 \(dialog "Subscription"\)/);
  assert.match(target(translateAcross(fixture("drawer-base"), fixture("drawer-tab"), "e10")), /^stale:/, "a button inside the replaced panel");
});

test("in a 500-row table only the rows that changed lose their refs in a later process", () => {
  const all = Array.from({ length: 500 }, (_, i) => 1001 + i);
  const a = snapshotIn("A", ordersYaml());
  const lost = (/** @type {string} */ after) => {
    const b = snapshotIn("B", after, a);
    return Object.keys(a.refs).filter((k) => b.refs[k]?.pw !== a.refs[k].pw).map((k) => a.refs[k].pw).sort();
  };
  assert.deepEqual(lost(ordersYaml({ ids: [...all, 1501] })), [], "a row added");
  assert.deepEqual(lost(ordersYaml({ ids: [...all].reverse() })), [], "the table re-sorted");
  assert.deepEqual(lost(ordersYaml({ ids: all.filter((id) => id !== 1200) })), ["r1200", "r1200a", "r1200b", "r1200c", "r1200d", "r1200e", "r1200f"], "a row deleted");
  // The shipped row's id and customer cells are unique and keep their names; the row, its status and
  // its buttons are known by the row's content, which changed.
  assert.deepEqual(lost(ordersYaml({ status: { 1043: "Shipped" } })), ["r1043", "r1043c", "r1043d", "r1043e", "r1043f"], "a status edited");
  assert.equal(target(translateAcross(ordersYaml(), ordersYaml({ ids: [...all].reverse() }), "r1003e")), "r1003e", "row 1003's Ship after a re-sort");
});

test("a page's outer container keeps its ref when anything inside it changes", () => {
  const page = (/** @type {string} */ last) => `- generic [ref=e1]:\n  - generic [ref=e2]:\n    - text: Orders\n  - generic [ref=e3]:\n    - text: ${last}`;
  assert.equal(target(translateAcross(page("clicked ship on 1043"), page("clicked ship on 1044"), "e1")), "e1");
  assert.match(target(translateAcross(page("clicked ship on 1043"), page("clicked ship on 1044"), "e3")), /^stale:/, "the container whose own text changed");
});

test("an element with no look-alike goes stale when an ancestor's own line changes or a twin appears", () => {
  const dialog = (/** @type {number} */ n) => `- dialog "Edit order ${n}" [ref=e1]:\n  - textbox "Note" [ref=e2]\n  - button "Save" [ref=e3]`;
  assert.equal(target(translateAcross(dialog(1043), dialog(1043), "e3")), "e3");
  assert.match(target(translateAcross(dialog(1043), dialog(1044), "e3")), /^stale: ref @e3 \(button "Save"\) is stale/, "Save of another order's dialog");
  const twin = `${dialog(1043)}\n  - button "Save" [ref=e4]`;
  assert.match(target(translateAcross(dialog(1043), twin, "e3")), /^stale:/);
});

test("a name this process resolved follows its element into the next snapshot when its surroundings change", () => {
  // Hovering the menu shows its list, and Playwright's snapshot then shows the menu's div above the
  // button, so the button's descriptor no longer matches. Playwright's own ref for it stays the same.
  const closed = '- generic [ref=e1]:\n  - heading "Menu" [level=1] [ref=e2]\n  - button "Account" [ref=e4]\n  - paragraph';
  const open = '- generic [ref=e1]:\n  - heading "Menu" [level=1] [ref=e2]\n  - generic [ref=e3]:\n    - button "Account" [ref=e4]\n    - list [ref=e5]:\n      - listitem [ref=e6]:\n        - link "Billing" [ref=e7] [cursor=pointer]:\n          - /url: "#"\n  - paragraph';
  const table = snapshotIn("A", closed);
  const name = nameOf(table, "e4");
  assert.match(target(translateAcross(closed, open, "e4")), /^stale:/, "the descriptor alone cannot tell");
  const nodes = parseSnapshot(open);
  const next = nextRefTable(table, nodes, nodes.map((n) => n.ref), { ...PAGE, processNonce: "B" }, new Map([[name, "e4"]]));
  assert.equal(next.refs[name]?.pw, "e4");
  assert.equal(translateRef(next, name, { ...PAGE, processNonce: "C", fresh: parseSnapshot(open) }).kind, "found", "and a later process finds it on the open menu");
});

test("a Playwright ref given anew to another element does not carry a name", () => {
  // An iframe's next document is numbered from 1 again under the same prefix.
  const before = '- iframe [ref=e1]:\n  - button "Confirm payment" [ref=f1e3]';
  const after = '- iframe [ref=e1]:\n  - button "Done" [ref=f1e3]';
  const table = snapshotIn("A", before);
  const name = nameOf(table, "f1e3");
  const nodes = parseSnapshot(after);
  const next = nextRefTable(table, nodes, nodes.map((n) => n.ref), { ...PAGE, processNonce: "B" }, new Map([[name, "f1e3"]]));
  assert.equal(next.refs[name], undefined);
});

test("a name whose element this process saw go does not move to the row that took its place", () => {
  const list = (/** @type {string} */ ref) => `- list [ref=e1]:\n  - listitem [ref=e2]:\n    - button "Delete" [ref=${ref}]`;
  const table = snapshotIn("A", list("e5"));
  const name = nameOf(table, "e5");
  const nodes = parseSnapshot(list("e9"));
  const next = nextRefTable(table, nodes, nodes.map((n) => n.ref), { ...PAGE, processNonce: "B" }, new Map([[name, "e5"]]));
  assert.equal(next.refs[name], undefined);
});

test("resolving a name this process already resolved finds that element or nothing, never a look-alike", () => {
  const list = (/** @type {string} */ ref) => `- list [ref=e1]:\n  - listitem [ref=e2]:\n    - button "Delete" [ref=${ref}]`;
  const table = snapshotIn("A", list("e5"));
  const name = nameOf(table, "e5");
  const slid = { ...PAGE, processNonce: "B", fresh: parseSnapshot(list("e9")) };
  assert.equal(translateRef(table, name, slid).kind, "found", "a process that knows nothing matches by descriptor");
  assert.match(target(translateRef(table, name, { ...slid, known: "e5" })), /^stale:/, "the row this run deleted is gone; the next row is another element");
  const closed = '- generic [ref=e1]:\n  - button "Account" [ref=e4]';
  const open = '- generic [ref=e1]:\n  - generic [ref=e3]:\n    - button "Account" [ref=e4]\n    - list [ref=e5]';
  const menu = snapshotIn("A", closed);
  assert.equal(target(translateRef(menu, nameOf(menu, "e4"), { ...PAGE, processNonce: "B", fresh: parseSnapshot(open), known: "e4" })), "e4", "the element itself, whatever changed around it");
});

test("in the same process an iframe's ref holds while its frame shows the same document, and is stale after", () => {
  // Playwright numbers the iframe's new document from 1 again under the same prefix.
  const before = parseSnapshot('- iframe [ref=e1]:\n  - button "Continue" [ref=f1e3]');
  const at = (/** @type {string} */ doc) => ({ ...PAGE, processNonce: "B", frames: { f1: doc } });
  const t1 = nextRefTable(undefined, before, before.map((n) => n.ref), at("doc1"));
  const name = nameOf(t1, "f1e3");
  assert.equal(target(translateRef(t1, name, at("doc1"))), "f1e3");
  assert.match(target(translateRef(t1, name, at("doc2"))), /^stale: .*could not confirm that the frame it was in still shows the same page/);
  assert.match(target(translateRef(t1, name, { ...PAGE, processNonce: "B" })), /^stale:/, "a frame baton cannot read is not trusted");
  const step2 = parseSnapshot('- iframe [ref=e1]:\n  - heading "Step 2" [ref=f1e2]\n  - button "Continue" [ref=f1e3]');
  assert.equal(nextRefTable(t1, step2, step2.map((n) => n.ref), at("doc2")).refs[name], undefined, "step 2's Continue is another element");
  const deleted = parseSnapshot('- iframe [ref=e1]:\n  - button "Continue" [ref=f1e7]');
  assert.equal(nextRefTable(t1, deleted, deleted.map((n) => n.ref), at("doc1")).refs[name], undefined, "a new element in the same frame");
});

test("an iframe's ref prefix maps to the iframe element that holds it", () => {
  const yaml = '- generic [ref=e1]:\n  - iframe "Pay" [ref=e2]:\n    - button "Buy" [ref=f1e2]\n    - iframe [ref=f1e3]:\n      - button "3DS" [ref=f2e1]\n  - iframe [ref=e5]';
  assert.deepEqual(Object.fromEntries(framesOf(yaml)), { f1: "e2", f2: "f1e3" });
  const navigated = '- generic [ref=f3e1]:\n  - button "Go" [ref=f3e2]\n  - iframe [ref=f3e3]:\n    - button "Pay" [ref=f4e1]';
  assert.deepEqual(Object.fromEntries(framesOf(navigated)), { f3: "", f4: "f3e3" }, "after a navigation the main frame's refs carry a prefix too");
});

test("at the end of a run each name it used follows its element or goes; the names it did not use stay", () => {
  const page = (/** @type {string} */ body) => `- main [ref=e1]:\n${body}`;
  const table = snapshotIn("A", page('  - region "Item" [ref=e2]:\n    - button "Delete" [ref=e3]\n  - button "Help" [ref=e4]\n  - button "Approve" [ref=e5]\n  - button "Save" [ref=e6]'));
  const [del, help, approve, save] = ["e3", "e4", "e5", "e6"].map((pw) => nameOf(table, pw));
  // Approve became "Approved" on the same node, so Playwright numbered it anew (e10).
  const after = parseSnapshot(page('  - region "Item" [ref=e7]:\n    - button "Delete" [ref=e8]\n  - group "Footer" [ref=e9]:\n    - button "Save" [ref=e6]\n  - button "Help" [ref=e4]\n  - button "Approved" [ref=e10]'));
  const kept = keepResolved(table, after, new Map([[del, "e3"], [approve, "e5"], [save, "e6"]]));
  assert.equal(kept.refs[del], undefined, "the deleted item's Delete is gone; the next item's is another element");
  assert.equal(kept.refs[approve], undefined, "renamed: the next item's Approve must not take the name");
  assert.equal(kept.refs[help], table.refs[help], "not used by this run");
  assert.equal(target(translateRef(kept, save, { ...PAGE, processNonce: "C", fresh: after })), "e6", "a moved element is found where it is now");
  assert.equal(keepResolved(table, after, new Map([[help, null]])).refs[help], undefined, "its frame loaded another page");
  const twice = keepResolved(table, after, new Map([[save, "e6"], [help, "e6"]]));
  assert.equal(twice.refs[save] ?? twice.refs[help], undefined, "two names claiming one element: neither keeps it");
});

test("a look-alike in another place does not take the name of an element that went away", () => {
  const before = '- generic [ref=e1]:\n  - generic [ref=e2]:\n    - button "Delete" [ref=e3]';
  const after = '- generic [ref=e1]:\n  - generic [ref=e7]:\n    - generic [ref=e8]:\n      - button "Delete" [ref=e9]';
  assert.match(target(translateAcross(before, after, "e3")), /^stale:/);
});

test("a look-alike resolved at a lower level still counts toward the ordinal of the others", () => {
  // e3 is unique within its row; e5 and e6 share a row, so they are told apart at the list level,
  // where e3 also matches.
  const y = '- list [ref=e1]:\n  - listitem [ref=e2]:\n    - button "Delete" [ref=e3]\n  - listitem [ref=e4]:\n    - button "Delete" [ref=e5]\n    - button "Delete" [ref=e6]';
  for (const ref of ["e3", "e5", "e6"]) assert.equal(target(translateAcross(y, y, ref)), ref);
});

test("a typed value does not make the field or its neighbours stale", () => {
  const before = fixture("httpbin");
  const after = before.replace('textbox "Customer name:" [ref=e5]', 'textbox "Customer name:" [ref=e5]: Ada');
  assert.equal(target(translateAcross(before, after, "e5")), "e5");
  assert.equal(target(translateAcross(before, after, "e8")), "e8");
});

test("same process uses the ref as is; reload and navigation are stale; unknown refs are stale", () => {
  const table = snapshotIn("A", fixture("httpbin"));
  const name = nameOf(table, "e5");
  assert.deepEqual(translateRef(table, name, { ...PAGE, processNonce: "A" }), { kind: "found", pw: "e5" });
  assert.match(target(translateRef(table, name, { ...PAGE, loaderId: "L2", processNonce: "A" })), /reloaded or navigated/);
  assert.match(target(translateRef(table, name, { ...PAGE, url: "https://example.com/other", processNonce: "B", fresh: [] })), /moved from/);
  assert.match(target(translateRef(table, "e999", { ...PAGE, processNonce: "A" })), /not on this page any more/);
});

test("a name is never given to a second element, even when Playwright reuses its number", () => {
  // Process A sees a form; after a search, process B's Playwright numbers a column header e2.
  const form = '- generic [ref=e1]:\n  - text: Plan code\n  - textbox "Plan code" [ref=e2]\n  - button "Search" [ref=e3]';
  const results = '- generic [ref=e1]:\n  - columnheader "Plan code" [ref=e2]\n  - button "Search" [ref=e3]';
  const a = snapshotIn("A", form);
  const b = snapshotIn("B", results, a);
  const textbox = nameOf(a, "e2");
  assert.equal(b.refs[textbox], undefined, "the textbox's name is dropped");
  assert.match(target(translateRef(b, textbox, { ...PAGE, processNonce: "B" })), /not on this page any more/);
  const header = nameOf(b, "e2");
  assert.notEqual(header, textbox);
  assert.ok(Number(header.slice(1)) >= a.next, `${header} is a new number`);
});

test("names follow their element across processes; new elements get new numbers", () => {
  const a = snapshotIn("A", fixture("board-base"));
  const b = snapshotIn("B", fixture("board-removed"), a);
  assert.equal(b.refs[nameOf(a, "e7")], undefined, "Alpha's Delete is gone with its row");
  assert.equal(b.refs[nameOf(a, "e11")].pw, "e9", "Gamma's Delete keeps its name at its new position");
  const c = snapshotIn("C", fixture("board-inserted"), b);
  const fresh = Object.keys(c.refs).filter((k) => !(k in b.refs));
  assert.ok(fresh.length > 0 && fresh.every((k) => Number(k.slice(1)) >= a.next), `new section got new numbers: ${fresh}`);
  assert.ok(!(nameOf(a, "e7") in c.refs), "a dropped name is not handed out again");
});

test("a re-snapshot in the same process keeps names and numbers only the new elements", () => {
  const nodes = parseSnapshot(fixture("board-base"));
  const page = { ...PAGE, processNonce: "A" };
  const first = nextRefTable(undefined, nodes, ["e7", "e9"], page);
  const second = nextRefTable(first, nodes, ["e9", "e11", "e7"], page);
  assert.deepEqual(
    Object.fromEntries(Object.entries(second.refs).map(([k, e]) => [k, e.pw])),
    { e1: "e7", e2: "e9", e3: "e11" },
  );
});

test("after a navigation no name carries over and numbering continues", () => {
  const a = snapshotIn("A", fixture("board-base"));
  const b = snapshotIn("A", fixture("board-base"), a, { ...PAGE, loaderId: "L2" });
  assert.ok(Object.keys(b.refs).every((k) => Number(k.slice(1)) >= a.next));
});

test("viewport render keeps what is on screen, drops what is below, and shows baton names", () => {
  const yaml = fixture("iana.boxes");
  const { lines, refs } = selectForAgent(yaml, { scope: "viewport", width: 1280, height: 713 });
  assert.ok(refs.includes("f2e45") && !refs.includes("f2e86"), "footer link at y=862 is below a 713 px viewport");
  const table = nextRefTable(undefined, parseSnapshot(yaml), refs, { ...PAGE, processNonce: "A" });
  const text = labelRefs(lines, table);
  assert.match(text, new RegExp(`link "Time Zone Database" \\[@${nameOf(table, "f2e45")}\\]`));
  assert.doesNotMatch(text, /\[box=|\[ref=|@f\d/);
});

test("a snapshot with nothing but unnamed containers counts as empty", () => {
  assert.equal(isEmptySnapshot([]), true);
  assert.equal(isEmptySnapshot(["- generic [ref=e1]:", "  - generic [ref=e2]"]), true, "an SPA root before it renders");
  assert.equal(isEmptySnapshot(["- generic [ref=e1]:", "  - text: Loading"]), false);
  assert.equal(isEmptySnapshot(["- generic [ref=e1]: Loading"]), false);
  assert.equal(isEmptySnapshot(selectForAgent(fixture("board-base"), { scope: "full_page" }).lines), false);
});

test("the empty-snapshot note tells the agent to wait for a real element", () => {
  const note = emptySnapshotNote("viewport", "https://app.example/#/search", 2004);
  assert.match(note, /^\[baton\] empty snapshot: the viewport of https:\/\/app\.example\/#\/search had no accessible content after 2004 ms/);
  assert.match(note, /page\.waitForSelector\(/);
  assert.match(note, /scope: "full_page"/);
  assert.doesNotMatch(emptySnapshotNote("full_page", "u", 1), /scope: "full_page"/);
});

test("subtree render shows only the root's descendants", () => {
  const { lines, refs } = selectForAgent(fixture("board-base"), { scope: "subtree", root: "e13" });
  assert.match(lines[0], /^- region "Done" \[ref=e13\]/);
  assert.deepEqual(refs, ["e13", "e14", "e15", "e16", "e17", "e18"]);
});

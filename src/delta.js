// @ts-check
// Delta snapshots: what changed on a page since the snapshot the agent last read. Pure: no I/O.
//
// A delta is a view of the very lines a full snapshot returns now, diffed against the lines of the
// last one. Refs come from the same table either way, so every ref a delta prints resolves exactly as
// it would from a full snapshot, and an unchanged line (ref included) is byte-identical to what the
// agent read before. Each line gets a gutter the page cannot supply: " " context, "+" added,
// "~" the same element with new text, "-" removed, "=" baton's own note.

/**
 * The lines the agent last read on a page, and what they were read from.
 * @typedef {object} Baseline
 * @property {string} url
 * @property {string} loaderId
 * @property {string} scope   "viewport", "full_page" or "subtree @e12"; another scope is not comparable
 * @property {number} takenAt ms since the epoch
 * @property {string[]} lines labelled lines, as the agent read them
 */

/** @typedef {{ op: "keep", a: number, b: number } | { op: "del", a: number } | { op: "add", b: number }} Edit */

/**
 * What `snapshot({ delta: true })` shows. `note` is baton's own text and goes outside the page-content
 * block; `body` is page text for inside it.
 * @typedef {{ kind: "full", note: string } | { kind: "unchanged", note: string } | { kind: "delta" | "dialog", note: string, body: string }} DeltaView
 */

/** A delta bigger than this share of the full snapshot (in characters) is replaced by the full snapshot. */
export const FALLBACK_RATIO = 0.5;

const MAX_GAP_EDITS = 256;
/** An element of at most this many lines around a change is shown whole, and so is a removed run of at most this many; a longer one shows its first line and a count. */
const SMALL = 12;

/**
 * Line diff with exact equality. Lines that occur once on each side anchor it (almost every snapshot
 * line carries a unique ref), their longest common order is kept, and the gaps between anchors are
 * diffed with Myers' algorithm. A gap that needs more than 256 edits is replaced whole.
 * @param {string[]} a @param {string[]} b @returns {Edit[]}
 */
export function diffLines(a, b) {
  /** @type {Edit[]} */
  const out = [];
  diffRange(a, b, 0, a.length, 0, b.length, out);
  return out;
}

/** @param {string[]} a @param {string[]} b @param {number} a0 @param {number} a1 @param {number} b0 @param {number} b1 @param {Edit[]} out */
function diffRange(a, b, a0, a1, b0, b1, out) {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push({ op: "keep", a: a0++, b: b0++ });
  /** @type {Edit[]} */
  const tail = [];
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push({ op: "keep", a: --a1, b: --b1 });
  if (a0 === a1 || b0 === b1) {
    for (let i = a0; i < a1; i++) out.push({ op: "del", a: i });
    for (let j = b0; j < b1; j++) out.push({ op: "add", b: j });
  } else {
    const anchors = uniqueAnchors(a, b, a0, a1, b0, b1);
    if (anchors.length) {
      let [pa, pb] = [a0, b0];
      for (const [i, j] of anchors) {
        diffRange(a, b, pa, i, pb, j, out);
        out.push({ op: "keep", a: i, b: j });
        [pa, pb] = [i + 1, j + 1];
      }
      diffRange(a, b, pa, a1, pb, b1, out);
    } else myers(a, b, a0, a1, b0, b1, out);
  }
  for (let k = tail.length - 1; k >= 0; k--) out.push(tail[k]);
}

/**
 * Pairs of positions of lines that occur exactly once in each range, longest increasing run of them.
 * @param {string[]} a @param {string[]} b @param {number} a0 @param {number} a1 @param {number} b0 @param {number} b1
 * @returns {[number, number][]}
 */
function uniqueAnchors(a, b, a0, a1, b0, b1) {
  /** @type {Map<string, { a: number, na: number, b: number, nb: number }>} */
  const seen = new Map();
  for (let i = a0; i < a1; i++) {
    const s = seen.get(a[i]);
    if (s) s.na++;
    else seen.set(a[i], { a: i, na: 1, b: -1, nb: 0 });
  }
  for (let j = b0; j < b1; j++) {
    const s = seen.get(b[j]);
    if (s) {
      s.nb++;
      s.b = j;
    }
  }
  /** @type {[number, number][]} */
  const pairs = [];
  for (const s of seen.values()) if (s.na === 1 && s.nb === 1) pairs.push([s.a, s.b]);
  pairs.sort((x, y) => x[0] - y[0]);
  // Longest increasing subsequence on the b positions (patience sorting).
  /** @type {number[]} */
  const tops = [];
  /** @type {number[]} */
  const back = new Array(pairs.length);
  pairs.forEach(([, j], k) => {
    let lo = 0;
    let hi = tops.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tops[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    back[k] = lo > 0 ? tops[lo - 1] : -1;
    tops[lo] = k;
  });
  /** @type {[number, number][]} */
  const run = [];
  for (let k = tops.length ? tops[tops.length - 1] : -1; k !== -1; k = back[k]) run.push(pairs[k]);
  return run.reverse();
}

/** Myers' O(ND) diff of a gap, or replace-all past MAX_GAP_EDITS. @param {string[]} a @param {string[]} b @param {number} a0 @param {number} a1 @param {number} b0 @param {number} b1 @param {Edit[]} out */
function myers(a, b, a0, a1, b0, b1, out) {
  const n = a1 - a0;
  const m = b1 - b0;
  const max = Math.min(n + m, MAX_GAP_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  /** @type {Int32Array[]} */
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) x++, y++;
      v[off + k] = x;
      if (x >= n && y >= m) return out.push(...backtrack(trace, off, n, m, a0, b0, d));
    }
  }
  for (let i = a0; i < a1; i++) out.push({ op: "del", a: i });
  for (let j = b0; j < b1; j++) out.push({ op: "add", b: j });
}

/** @param {Int32Array[]} trace @param {number} off @param {number} n @param {number} m @param {number} a0 @param {number} b0 @param {number} dEnd @returns {Edit[]} */
function backtrack(trace, off, n, m, a0, b0, dEnd) {
  /** @type {Edit[]} */
  const rev = [];
  let x = n;
  let y = m;
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = v[off + pk];
    const py = px - pk;
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) rev.push({ op: "keep", a: a0 + --x, b: b0 + --y });
    if (down) rev.push({ op: "add", b: b0 + --y });
    else rev.push({ op: "del", a: a0 + --x });
  }
  while (x > 0 && y > 0) rev.push({ op: "keep", a: a0 + --x, b: b0 + --y });
  return rev.reverse();
}

const indentOf = (/** @type {string} */ l) => /^ */.exec(l)?.[0].length ?? 0;
const REF = /\[@(e\d+)\]/g;

/** Parent line of each line, by indentation; -1 at the top. @param {string[]} lines */
function parents(lines) {
  /** @type {number[]} */
  const out = new Array(lines.length);
  /** @type {number[]} */
  const stack = [];
  lines.forEach((l, i) => {
    const ind = indentOf(l);
    while (stack.length && indentOf(lines[stack[stack.length - 1]]) >= ind) stack.pop();
    out[i] = stack.length ? stack[stack.length - 1] : -1;
    stack.push(i);
  });
  return out;
}

/**
 * The gutter lines of a delta. Context for each change: its ancestors, the nearest heading above it, and the whole of the largest small element around it (up to 12 lines: a
 * table row), because a row's unchanged cells are what says which row it is. When a container loses
 * more lines than it keeps (a filter), its remaining lines are shown whole, because they are the news.
 * @param {string[]} a the baseline's lines @param {string[]} b the current lines @param {Edit[]} edits
 * @param {ReadonlySet<string>} names every name in the current ref table
 * @returns {{ lines: string[], added: number, changed: number, removed: number, unchanged: number }}
 */
export function renderDelta(a, b, edits, names) {
  const pa = parents(a);
  const pb = parents(b);
  /** @type {Map<number, number>} */
  const kept = new Map();
  for (const e of edits) if (e.op === "keep") kept.set(e.a, e.b);
  /** @type {number[]} */
  const heading = new Array(b.length);
  b.forEach((l, i) => (heading[i] = /^\s*- heading\b/.test(l) ? i : i > 0 ? heading[i - 1] : -1));
  /** @type {number[]} end (exclusive) of each line's subtree in `b` */
  const end = new Array(b.length);
  for (let i = b.length - 1; i >= 0; i--) {
    let j = i + 1;
    while (j < b.length && pb[j] >= i && indentOf(b[j]) > indentOf(b[i])) j = end[j];
    end[i] = j;
  }
  /** @type {Set<number>} */
  const shown = new Set();
  const showWhole = (/** @type {number} */ from, /** @type {number} */ to) => {
    for (let j = from; j < to; j++) shown.add(j);
  };
  /** The largest element of at most SMALL lines that holds line `i` of `b`. */
  const around = (/** @type {number} */ i) => {
    if (i < 0 || end[i] - i > SMALL) return;
    while (pb[i] !== -1 && end[pb[i]] - pb[i] <= SMALL) i = pb[i];
    showWhole(i, end[i]);
  };
  /** Context for a change at position `at` of `b` (the first line after it), `indent` deep. */
  const context = (/** @type {number} */ at, /** @type {number} */ indent) => {
    let j = at - 1;
    while (j >= 0 && indentOf(b[j]) >= indent) j = pb[j];
    for (; j >= 0; j = pb[j]) shown.add(j);
    if (at > 0 && heading[at - 1] >= 0) shown.add(heading[at - 1]);
  };
  /** @type {Map<number, number>} lines removed under each kept container of `b` */
  const removedUnder = new Map();
  let at = 0;
  for (let k = 0; k < edits.length; k++) {
    const e = edits[k];
    if (e.op === "keep") {
      at = e.b + 1;
      continue;
    }
    if (k === 0 || edits[k - 1].op === "keep") context(e.op === "add" ? e.b : at, indentOf(e.op === "add" ? b[e.b] : a[e.a]));
    if (e.op === "add") {
      for (let j = pb[e.b]; j >= 0 && !shown.has(j); j = pb[j]) shown.add(j);
      around(e.b);
      shown.add(e.b);
      at = e.b + 1;
    } else {
      let p = pa[e.a];
      while (p !== -1 && !kept.has(p)) p = pa[p];
      const c = p === -1 ? -1 : /** @type {number} */ (kept.get(p));
      around(c);
      removedUnder.set(c, (removedUnder.get(c) ?? 0) + 1);
    }
  }
  for (const [c, removed] of removedUnder) {
    const to = c === -1 ? b.length : end[c];
    if (removed > to - c - 1) showWhole(c + 1, to);
  }

  /** @type {string[]} */
  const out = [];
  let added = 0;
  let changed = 0;
  let removed = 0;
  let unchanged = 0;
  let collapsed = 0;
  const flush = () => {
    if (collapsed) out.push(`= … ${plural(collapsed, "unchanged line")}`);
    collapsed = 0;
  };
  for (let k = 0; k < edits.length; ) {
    if (edits[k].op === "keep") {
      const e = /** @type {{ op: "keep", a: number, b: number }} */ (edits[k++]);
      unchanged++;
      if (shown.has(e.b)) {
        flush();
        out.push(`  ${b[e.b]}`);
      } else collapsed++;
      continue;
    }
    // One change block: its removed and added lines. A removed line whose ref is still on an added
    // line is the same element with new text, shown once as "~".
    /** @type {number[]} */
    const dels = [];
    /** @type {number[]} */
    const adds = [];
    for (; k < edits.length && edits[k].op !== "keep"; k++) {
      const e = edits[k];
      if (e.op === "del") dels.push(e.a);
      else if (e.op === "add") adds.push(e.b);
    }
    flush();
    const refsOf = (/** @type {string} */ l) => [...l.matchAll(REF)].map((m) => m[1]);
    const addedRefs = new Set(adds.flatMap((j) => refsOf(b[j])));
    const gone = dels.filter((i) => !refsOf(a[i]).some((r) => addedRefs.has(r)));
    const changedRefs = new Set(dels.flatMap((i) => refsOf(a[i]).filter((r) => addedRefs.has(r))));
    removed += gone.length;
    for (const i of gone.length > SMALL ? gone.slice(0, 1) : gone) out.push(`- ${a[i].replace(REF, (_, r) => (names.has(r) ? `[@${r} not shown]` : `[@${r} gone]`))}`);
    if (gone.length > SMALL) out.push(`= … ${plural(gone.length - 1, "more removed line")}`);
    for (const j of adds) {
      const isChange = refsOf(b[j]).some((r) => changedRefs.has(r));
      if (isChange) changed++;
      else added++;
      out.push(`${isChange ? "~" : "+"} ${b[j]}`);
    }
  }
  flush();
  return { lines: out, added, changed, removed, unchanged };
}

const count = (/** @type {number} */ n) => n.toLocaleString("en-US");
const plural = (/** @type {number} */ n, /** @type {string} */ what) => `${count(n)} ${what}${n === 1 ? "" : "s"}`;
const ago = (/** @type {number} */ ms) => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** Each visible dialog's line and the lines indented under it. @param {string[]} lines */
function dialogLines(lines) {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)- (?:dialog|alertdialog)\b/.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].length - lines[j].trimStart().length > m[1].length) j++;
    out.push(...lines.slice(i, j));
    i = j - 1;
  }
  return out;
}

/**
 * The whole decision for `snapshot({ delta: true })`. Falls back to the full snapshot (and says why)
 * when there is no baseline, the page has a new document, the scope differs, or the delta would be
 * bigger than FALLBACK_RATIO of the full snapshot.
 * @param {Baseline | undefined} base
 * @param {{ label: string, url: string, loaderId: string, scope: string, lines: string[], names: ReadonlySet<string>, now: number }} cur
 * @returns {DeltaView}
 */
export function deltaView(base, cur) {
  const full = (/** @type {string} */ why) => ({ kind: /** @type {const} */ ("full"), note: `[baton] full snapshot, not a delta: ${why}. The next snapshot({ delta: true }) of ${cur.label} compares against this one.` });
  if (!base) return full(`there is no earlier snapshot of ${cur.label} to compare with`);
  if (base.url !== cur.url || base.loaderId !== cur.loaderId) return full(`${cur.label} loaded a new document since its last snapshot (a navigation or reload), so refs from before are stale`);
  if (base.scope !== cur.scope) return full(`the last snapshot of ${cur.label} was ${base.scope}, this one is ${cur.scope}`);
  const since = `since its snapshot ${ago(cur.now - base.takenAt)} ago`;
  // Focus moves with every click; a line whose only change is [active] is not news.
  const unfocused = (/** @type {string[]} */ ls) => ls.map((l) => l.replace(/ \[active\]/g, ""));
  const edits = diffLines(unfocused(base.lines), unfocused(cur.lines));
  if (edits.every((e) => e.op === "keep")) {
    return { kind: "unchanged", note: `[baton] delta: nothing changed on ${cur.label} ${since} (${plural(cur.lines.length, "line")}). Every ref from that snapshot still works.` };
  }
  const d = renderDelta(base.lines, cur.lines, edits, cur.names);
  const body = d.lines.join("\n");
  const fullSize = cur.lines.join("\n").length;
  if (body.length > FALLBACK_RATIO * fullSize) {
    // Opening a modal often re-renders the page behind it, so the delta is the whole page, while the
    // agent wants the dialog. Measured on a real back office: 365 changed lines, 201 in the full page.
    const opened = dialogLines(cur.lines);
    if (opened.length > 0 && dialogLines(base.lines).length === 0)
      return {
        kind: "dialog",
        note:
          `[baton] a dialog opened on ${cur.label} and the page behind it changed too (${plural(d.added + d.changed + d.removed, "line")}), so this shows only the dialog, not a delta. ` +
          `Its refs work. Refs from before outside it may be stale; snapshot() without delta shows the whole page. The next snapshot({ delta: true }) of ${cur.label} compares against the whole page as it is now.`,
        body: opened.join("\n"),
      };
    return full(`${plural(d.added + d.changed + d.removed, "line")} changed, and the delta would be ${Math.round((100 * body.length) / fullSize)}% of the size of the full snapshot (${plural(cur.lines.length, "line")})`);
  }
  return {
    kind: "delta",
    note:
      `[baton] delta of ${cur.label} ${since}: ${count(d.added)} added, ${count(d.changed)} changed, ${count(d.removed)} removed; ${plural(d.unchanged, "unchanged line")}, collapsed except for context. ` +
      `Gutter: "+" added, "~" same element with new text, "-" removed (its ref is gone), "=" baton's note, " " unchanged context. Refs work as in a full snapshot.`,
    body,
  };
}

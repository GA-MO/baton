// @ts-check
// Snapshot refs that survive across baton processes. Pure: no Playwright, no I/O.
//
// Playwright's aria-ref engine resolves refs only against the last snapshot taken by the same
// connection, and a new process renumbers refs in DOM order. So agents never see Playwright's refs.
// baton names each element itself (`e1`, `e2`, ... per page, never reused) and keeps, per name, the
// Playwright ref in the process that took the table plus a descriptor. Within that process a name goes
// straight to `aria-ref=`; in a later process the element is re-found by its descriptor: role, name,
// and the hash of the nearest ancestor subtree that tells it apart from look-alikes ("the Delete
// button in the Gamma row", not "the third Delete button"). That hash leaves out the element's own
// descendants, so a drawer whose tab or menu changes is still the same drawer. Anything ambiguous is
// stale, never a guess.

import { createHash } from "node:crypto";

/**
 * @typedef {object} RefDescriptor
 * @property {string} role
 * @property {string} name
 * @property {number} up       which ancestor `context` hashes: 1 = parent; the outermost level is the whole document;
 *                             0 = no look-alike has the same ancestors' own lines, which `context` hashes;
 *                             -1 = its own content tells it from its look-alikes (a table row), and `context`
 *                             hashes that content and its ancestors' own lines
 * @property {string} context  subtree hash of that ancestor
 * @property {number} ordinal  index among nodes with equal (role, name, context), in document order
 * @property {number} count    number of such nodes; a different count means the neighborhood changed
 */

/** @typedef {RefDescriptor & { pw: string }} RefEntry  `pw` is Playwright's ref in the process that took the table */

/**
 * @typedef {object} RefTable
 * @property {string} url
 * @property {string} loaderId      main-frame document identity; a reload at the same URL changes it
 * @property {string} processNonce  the baton process that took the snapshot
 * @property {number} next          number of the next new name; it only grows, so no name is given twice
 * @property {Record<string, RefEntry>} refs  every name still on the page, by the name agents type
 * @property {Record<string, string>} [frames] each iframe's document, by its refs' prefix, in that process
 */

/**
 * @typedef {object} SnapshotNode
 * @property {string} ref
 * @property {string} role
 * @property {string} name
 * @property {number} levels               ancestor levels, the outermost being the whole document
 * @property {number} size                 lines below it
 * @property {(up: number) => string} context  hash of ancestor `up` with this node's descendants left out; 0 hashes the ancestors' own lines, -1 those and the node's own subtree
 */

/** @typedef {{ kind: "found", pw: string } | { kind: "stale", message: string }} Translation */

/** The prefix of an iframe's Playwright ref, such as `f1`; "" for a ref in the main frame. @param {string} pw */
export const framePrefix = (pw) => /^(f\d+)e\d+$/.exec(pw)?.[1] ?? "";

/**
 * Which frame holds the refs of each prefix, as the Playwright ref of its iframe element in the same
 * snapshot; "" for the main frame, whose refs Playwright prefixes too after a navigation in the same
 * process. An iframe's line comes first, then its document's lines, one level deeper.
 * @param {string} yaml @returns {Map<string, string>}
 */
export function framesOf(yaml) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const ls = lines(yaml);
  /** @type {number[]} indents of the iframes around the current line */
  const inside = [];
  ls.forEach((l, i) => {
    while (inside.length && inside[inside.length - 1] >= l.indent) inside.pop();
    const ref = /\[ref=([^\]]+)\]/.exec(l.text)?.[1];
    if (ref && inside.length === 0 && framePrefix(ref) && !out.has(framePrefix(ref))) out.set(framePrefix(ref), "");
    if (!ref || !/^iframe\b/.test(l.text)) return;
    inside.push(l.indent);
    for (let k = i + 1; k < ls.length && ls[k].indent > l.indent; k++) {
      const p = framePrefix(/\[ref=([^\]]+)\]/.exec(ls[k].text)?.[1] ?? "");
      if (p && p !== framePrefix(ref)) {
        if (!out.has(p)) out.set(p, ref);
        break;
      }
    }
  });
  return out;
}

/** An element with at most this many lines below it can be known by its content. */
const RECORD_LINES = 40;

const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

/**
 * @typedef {object} Line
 * @property {number} indent
 * @property {string} text      the line after "- ", YAML key quoting removed
 */

/** @param {string} yaml @returns {Line[]} */
function lines(yaml) {
  /** @type {Line[]} */
  const out = [];
  for (const raw of yaml.split("\n")) {
    const m = /^(\s*)- (.*)$/.exec(raw);
    if (!m) {
      if (out.length && raw.trim()) out[out.length - 1].text += `\n${raw.trim()}`;
      continue;
    }
    let text = m[2];
    // YAML quotes the whole key when it holds ": " or similar; '' is an escaped quote.
    const q = /^'((?:[^']|'')*)'(:.*)?$/.exec(text);
    if (q) text = q[1].replace(/''/g, "'") + (q[2] ?? "");
    out.push({ indent: m[1].length, text });
  }
  return out;
}

/** @param {string} text */
function parseHead(text) {
  const m = /^([^\s:"[]+)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]]*\])*)(?::(?: (.*))?)?$/s.exec(text);
  if (!m) return { role: text, name: "", attrs: "", value: "" };
  let name = m[2] ?? "";
  try {
    if (m[2] !== undefined) name = JSON.parse(`"${m[2]}"`);
  } catch {}
  return { role: m[1], name, attrs: m[3] ?? "", value: m[4] ?? "" };
}

/** The part of a line that identifies an element, without volatile state. @param {string} text */
function identity(text) {
  const { role, name, attrs, value } = parseHead(text);
  const kept = (attrs.match(/\[level=\d+\]/g) ?? []).join("");
  const val = VALUE_ROLES.has(role) ? "" : value;
  return `${role}|${name}|${kept}|${val}`;
}

/** @param {string} s */
const hash = (s) => createHash("sha1").update(s).digest("base64url").slice(0, 12);

/**
 * Parses Playwright's ai-mode snapshot into the nodes that carry refs. Contexts are computed on demand,
 * because each one rehashes the path from the node to that ancestor.
 * @param {string} yaml @returns {SnapshotNode[]}
 */
export function parseSnapshot(yaml) {
  const ls = lines(yaml);
  /** @type {{ line: Line, parent: number, children: number[] }[]} */
  const nodes = ls.map((line) => ({ line, parent: -1, children: [] }));
  /** @type {number[]} */
  const stack = [];
  /** @type {number[]} */
  const roots = [];
  nodes.forEach((n, i) => {
    while (stack.length && nodes[stack[stack.length - 1]].line.indent >= n.line.indent) stack.pop();
    if (stack.length) {
      n.parent = stack[stack.length - 1];
      nodes[n.parent].children.push(i);
    } else roots.push(i);
    stack.push(i);
  });
  const node = (/** @type {number} */ i, /** @type {string[]} */ childHashes) => hash(`${identity(nodes[i].line.text)}\n${childHashes.join(",")}`);
  /** @type {string[]} */
  const subtree = new Array(nodes.length);
  /** @type {number[]} */
  const size = new Array(nodes.length);
  for (let i = nodes.length - 1; i >= 0; i--) {
    subtree[i] = node(i, nodes[i].children.map((c) => subtree[c]));
    size[i] = nodes[i].children.reduce((n, c) => n + 1 + size[c], 0);
  }
  /** Hashes of `children` with the one on the path replaced by its masked hash. */
  const swap = (/** @type {number[]} */ children, /** @type {number} */ onPath, /** @type {string} */ masked) =>
    children.map((c) => (c === onPath ? masked : subtree[c]));

  /** @type {SnapshotNode[]} */
  const out = [];
  nodes.forEach((n, i) => {
    const ref = /\[ref=([^\]]+)\]/.exec(n.line.text)?.[1];
    if (!ref) return;
    const { role, name, value } = parseHead(n.line.text);
    /** @type {number[]} */
    const path = [];
    for (let a = n.parent; a !== -1; a = nodes[a].parent) path.push(a);
    // chain[k]: ancestor k (0 = the node itself, path.length + 1 = document) with the node masked.
    const chain = [node(i, [])];
    let below = i;
    let lineage = "";
    let content = "";
    const context = (/** @type {number} */ up) => {
      if (up <= 0) {
        lineage ||= hash(path.map((a) => identity(nodes[a].line.text)).join("\n"));
        return up === 0 ? lineage : (content ||= hash(`${lineage}\n${subtree[i]}`));
      }
      while (chain.length <= up) {
        const k = chain.length;
        const prev = chain[k - 1];
        if (k <= path.length) {
          const a = path[k - 1];
          chain.push(node(a, swap(nodes[a].children, below, prev)));
          below = a;
        } else chain.push(hash(swap(roots, below, prev).join(",")));
      }
      return chain[up];
    };
    out.push({ ref, role, name: name || (VALUE_ROLES.has(role) ? "" : value), levels: path.length + 1, size: size[i], context });
  });
  return out;
}

/**
 * One descriptor per ref. An element with no look-alike under the same ancestors' lines is known by
 * those lines (up 0), so it survives changes around it and inside it. Otherwise a small element (a
 * record: a row, a card, a list item) is known by its own content when that is unique (up -1: "the row
 * with these cells"). Anything else is known by the nearest ancestor level at which it has no
 * look-alike, else by the document level with an ordinal. A big container is never known by its
 * content, because then any change inside it, such as a row added to a table body, would make it
 * stale. `count` and `ordinal` count every node with the same role, name and context at that level,
 * exactly as `translateRef` will.
 * @param {SnapshotNode[]} nodes @returns {Map<string, RefDescriptor>}
 */
export function describeSnapshot(nodes) {
  /** @type {Map<string, SnapshotNode[]>} */
  const lookAlikes = new Map();
  for (const n of nodes) {
    const k = `${n.role}\u0000${n.name}`;
    const g = lookAlikes.get(k);
    if (g) g.push(n);
    else lookAlikes.set(k, [n]);
  }
  /** @type {Map<string, RefDescriptor>} */
  const out = new Map();
  for (const group of lookAlikes.values()) {
    /** @type {Map<number, Map<string, SnapshotNode[]>>} level -> context -> nodes in document order */
    const byLevel = new Map();
    const atLevel = (/** @type {number} */ up) => {
      let m = byLevel.get(up);
      if (!m) {
        m = new Map();
        for (const n of group) {
          if (n.levels < up) continue;
          const same = m.get(n.context(up));
          if (same) same.push(n);
          else m.set(n.context(up), [n]);
        }
        byLevel.set(up, m);
      }
      return m;
    };
    /** How many look-alikes share each lineage (up 0) and each content (up -1). */
    const tally = (/** @type {number} */ up) => {
      /** @type {Map<string, number>} */
      const m = new Map();
      for (const n of group) m.set(n.context(up), (m.get(n.context(up)) ?? 0) + 1);
      return m;
    };
    const byLineage = tally(0);
    const byContent = group.length > 1 ? tally(-1) : new Map();
    for (const n of group) {
      const own = byLineage.get(n.context(0)) === 1 ? 0 : n.size <= RECORD_LINES && byContent.get(n.context(-1)) === 1 ? -1 : undefined;
      if (own !== undefined) {
        out.set(n.ref, { role: n.role, name: n.name, up: own, context: n.context(own), ordinal: 0, count: 1 });
        continue;
      }
      let up = 1;
      while (up < n.levels && /** @type {SnapshotNode[]} */ (atLevel(up).get(n.context(up))).length > 1) up++;
      const same = /** @type {SnapshotNode[]} */ (atLevel(up).get(n.context(up)));
      out.set(n.ref, { role: n.role, name: n.name, up, context: n.context(up), ordinal: same.indexOf(n), count: same.length });
    }
  }
  return out;
}

/** @type {WeakMap<SnapshotNode[], Map<string, SnapshotNode[]>>} */
const byRoleAndName = new WeakMap();

/** Nodes of `fresh` with `d`'s role and name, indexed once per snapshot: a table of 3,000 names would otherwise scan it 3,000 times. @param {SnapshotNode[]} fresh @param {{ role: string, name: string }} d */
function sameRoleAndName(fresh, d) {
  let index = byRoleAndName.get(fresh);
  if (!index) {
    index = new Map();
    for (const n of fresh) {
      const k = `${n.role}\u0000${n.name}`;
      const g = index.get(k);
      if (g) g.push(n);
      else index.set(k, [n]);
    }
    byRoleAndName.set(fresh, index);
  }
  return index.get(`${d.role}\u0000${d.name}`) ?? [];
}

/** @typedef {{ processNonce: string, url: string, loaderId: string }} PageState */

/**
 * Maps a name from an earlier snapshot to Playwright's ref on the current page, or says why it cannot.
 * `fresh` is a hidden re-snapshot of the current page, needed when another process took the table.
 * `known` is Playwright's ref this process already resolved the name to in this document: the name
 * then means that element, found with the same role and name, or nothing. `frames` is each iframe's
 * document now: Playwright numbers an iframe's next document from 1 again under the same prefix, so
 * in the process that took the table an iframe's ref holds only while its frame shows the same one.
 * @param {RefTable} table @param {string} name @param {PageState & { fresh?: SnapshotNode[], known?: string, frames?: Record<string, string> }} current
 * @returns {Translation}
 */
export function translateRef(table, name, current) {
  const d = table.refs[name];
  if (!d) return { kind: "stale", message: `ref @${name} is not on this page any more (or never was). Take a new snapshot` };
  const stale = (/** @type {string} */ why) => ({
    kind: /** @type {const} */ ("stale"),
    message: `ref @${name} (${d.role}${d.name ? ` "${d.name}"` : ""}) is stale: ${why}. Take a new snapshot`,
  });
  if (current.url !== table.url) return stale(`the page moved from ${table.url} to ${current.url}`);
  if (current.loaderId !== table.loaderId) return stale("the page reloaded or navigated since the snapshot");
  if (current.processNonce === table.processNonce) {
    const p = framePrefix(d.pw);
    if (!p) return { kind: "found", pw: d.pw };
    const doc = table.frames?.[p];
    return doc !== undefined && current.frames?.[p] === doc ? { kind: "found", pw: d.pw } : stale("baton could not confirm that the frame it was in still shows the same page");
  }
  if (!current.fresh) throw new Error("translateRef needs a fresh snapshot for a ref from another process");
  if (current.known !== undefined) {
    const same = sameRoleAndName(current.fresh, d).some((n) => n.ref === current.known);
    return same ? { kind: "found", pw: current.known } : stale("the element it named in this run changed or went away");
  }
  const matches = sameRoleAndName(current.fresh, d).filter((n) => n.levels >= d.up && n.context(d.up) === d.context);
  if (matches.length === 0) return stale("the element or its surroundings changed");
  if (matches.length !== d.count) return stale(`${d.count} matching elements became ${matches.length}`);
  return { kind: "found", pw: matches[d.ordinal].ref };
}

/**
 * The table after a new snapshot. Every name from `prev` whose element is still on the page keeps it
 * (shown or not); each shown element without a name gets the next number. A name that cannot be
 * carried over is dropped, never reassigned. `same` holds the names this process already resolved,
 * with Playwright's ref for each element in the current main-frame document: Playwright keeps that ref
 * on the element while its role and name stay, so it carries the name even where the element's
 * surroundings changed (a hover menu's div appearing above a button). The role and name are checked
 * again, so a ref number Playwright gave anew cannot carry it.
 * @param {RefTable | undefined} prev @param {SnapshotNode[]} nodes the new snapshot
 * @param {string[]} shown Playwright refs the agent is about to see, in order @param {PageState} current
 * @param {Map<string, string>} [same] @returns {RefTable}
 */
export function nextRefTable(prev, nodes, shown, current, same = new Map()) {
  const described = describeSnapshot(nodes);
  /** @type {Map<string, string | null>} Playwright ref -> name; null when two old names claim it */
  const carried = new Map();
  if (prev) {
    for (const name of Object.keys(prev.refs)) {
      const t = translateRef(prev, name, { ...current, fresh: nodes, known: same.get(name) });
      if (t.kind === "stale" || !described.has(t.pw)) continue;
      carried.set(t.pw, carried.has(t.pw) ? null : name);
    }
  }
  let next = prev?.next ?? 1;
  for (const pw of shown) if (!carried.has(pw) && described.has(pw)) carried.set(pw, `e${next++}`);
  /** @type {Record<string, RefEntry>} */
  const refs = {};
  for (const [pw, name] of carried) if (name) refs[name] = { .../** @type {RefDescriptor} */ (described.get(pw)), pw };
  return { ...current, next, refs };
}

/**
 * The table at the end of a run, for the next run: each name the run used follows its element by
 * Playwright's ref, described where the element is now, or is dropped, so the next run cannot take a
 * look-alike in its place for it. Dropped means stale, never wrong: an element that went away, one
 * renamed (Playwright numbers it anew), one missing from this snapshot for any reason (inert behind a
 * dialog), and one two used names claim. Names the run did not use stay as they were.
 * @param {RefTable} table @param {SnapshotNode[]} nodes a snapshot taken now, in the same document
 * @param {Map<string, string | null>} used Playwright's ref for each used name, null when its frame loaded another page or no snapshot could be taken
 * @returns {RefTable}
 */
export function keepResolved(table, nodes, used) {
  const described = describeSnapshot(nodes);
  /** @type {Map<string, number>} */
  const claims = new Map();
  for (const pw of used.values()) if (pw !== null) claims.set(pw, (claims.get(pw) ?? 0) + 1);
  const refs = { ...table.refs };
  for (const [name, pw] of used) {
    const was = refs[name];
    if (!was) continue;
    const d = pw === null || claims.get(pw) !== 1 ? undefined : described.get(pw);
    if (d && d.role === was.role && d.name === was.name) refs[name] = { ...d, pw: /** @type {string} */ (pw) };
    else delete refs[name];
  }
  return { ...table, refs };
}

/** @typedef {{ scope: "viewport", width: number, height: number } | { scope: "full_page" } | { scope: "subtree", root: string }} RenderScope */

/**
 * Picks what the agent reads from a `boxes: true` snapshot: viewport filtering (an element is kept when
 * its box intersects the viewport or a kept element sits inside it), with boxes removed. Lines keep
 * Playwright's `[ref=...]` for `labelRefs`. `root` is a Playwright ref.
 * @param {string} yaml @param {RenderScope} scope @returns {{ lines: string[], refs: string[] }}
 */
export function selectForAgent(yaml, scope) {
  const raw = yaml.split("\n").filter((l) => l.trim());
  const indent = raw.map((l) => /^(\s*)/.exec(l)?.[1].length ?? 0);
  /** @type {boolean[]} */
  let keep;
  let base = 0;
  if (scope.scope === "full_page") keep = raw.map(() => true);
  else if (scope.scope === "subtree") {
    const start = raw.findIndex((l) => l.includes(`[ref=${scope.root}]`));
    if (start === -1) throw new Error("the subtree root is no longer on the page; take a new snapshot");
    let end = start + 1;
    while (end < raw.length && indent[end] > indent[start]) end++;
    keep = raw.map((_, i) => i >= start && i < end);
    base = indent[start];
  } else {
    const visible = raw.map((l) => {
      const b = /\[box=(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)\]/.exec(l);
      if (!b) return undefined;
      const [x, y, w, h] = b.slice(1).map(Number);
      return w > 0 && h > 0 && x < scope.width && y < scope.height && x + w > 0 && y + h > 0;
    });
    keep = raw.map(() => false);
    /** @type {number[]} */
    const stack = [];
    raw.forEach((_, i) => {
      while (stack.length && indent[stack[stack.length - 1]] >= indent[i]) stack.pop();
      const parent = stack.length ? stack[stack.length - 1] : -1;
      const own = visible[i] ?? (parent === -1 ? true : visible[parent] ?? keep[parent]);
      if (own) {
        keep[i] = true;
        for (const a of stack) keep[a] = true;
      }
      stack.push(i);
    });
  }
  const lines = raw.filter((_, i) => keep[i]).map((l) => l.slice(base).replace(/ \[box=[^\]]*\]/g, ""));
  const refs = lines.flatMap((l) => [.../\[ref=([^\]]+)\]/.exec(l) ?? []].slice(1));
  return { lines, refs };
}

/** Replaces Playwright's refs with the table's names, as `[@e5]`. @param {string[]} lines @param {RefTable} table */
export function labelRefs(lines, table) {
  const names = new Map(Object.entries(table.refs).map(([name, e]) => [e.pw, name]));
  return lines.map((l) => l.replace(/ ?\[ref=([^\]]+)\]/g, (_, pw) => (names.has(pw) ? ` [@${names.get(pw)}]` : ""))).join("\n");
}

/** No lines, or only unnamed generic containers: nothing to read or act on. @param {string[]} lines */
export function isEmptySnapshot(lines) {
  return lines.every((l) => /^\s*- generic(?: \[[^\]]*\])*:?$/.test(l));
}

/** What `snapshot()` returns instead of an empty string. @param {RenderScope["scope"]} scope @param {string} url @param {number} waitedMs */
export function emptySnapshotNote(scope, url, waitedMs) {
  const where = { viewport: "the viewport", full_page: "the page", subtree: "the subtree" }[scope];
  return [
    `[baton] empty snapshot: ${where} of ${url} had no accessible content after ${waitedMs} ms.`,
    "If the page is still rendering (a single-page app), wait for an element you expect with",
    'page.waitForSelector("...") and take the snapshot again.',
    ...(scope === "viewport" ? ['For content outside the viewport, use snapshot({ scope: "full_page" }).'] : []),
  ].join("\n");
}

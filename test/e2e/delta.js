// @ts-check
// Delta snapshots end to end against a real agent Chrome and fixtures/orders.html (500 rows): a
// dialog opening, a row added through it, a status edit, a deleted row, a filter and a navigation,
// each acted on and looked at in a new `baton run`, plus a same-run edit. Every ref a delta prints is
// resolved and, for named cells, buttons, headings and links, its element's text compared with the
// line; Ship buttons taken from a delta are clicked and the page says which row they shipped.
// Prints one JSON line per check and a size and time line per step; exits 1 if any check fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9557 FIXTURE_PORT=9558 node test/e2e/delta.js
import fs from "node:fs";
import path from "node:path";
import { FIXTURES, baton, fixtureServer, frontmost, runScript, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, env } = scratchEnv();
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const server = await fixtureServer();
const sampler = frontmost(path.dirname(home));

/**
 * Runs `body` on space 1's p1 in a new `baton run`, then takes a delta and a full snapshot of the same
 * state, timing each, and resolves every ref the delta prints.
 * @param {string} body
 */
function step(body) {
  const t0 = Date.now();
  const text = runScript(
    env,
    `const t = await taskSpace(1); const p = t.page("p1"); const out = {};
    ${body}
    let t1 = Date.now(); out.delta = await p.snapshot({ scope: "full_page", delta: true }); out.deltaMs = Date.now() - t1;
    out.refs = [];
    for (const line of out.delta.split("\\n")) {
      const m = /^[ +~] +- (\\w+)(?: "((?:[^"\\\\]|\\\\.)*)")?.* \\[@(e\\d+)\\]/.exec(line);
      if (!m) continue;
      let text;
      try {
        const own = await p.innerText("@" + m[3]);
        text = m[2] && ["cell", "button", "heading", "link"].includes(m[1]) ? own.split("\\n").slice(1, -1).join(" ") : "resolved";
      } catch (e) { text = "error: " + e.message; }
      out.refs.push({ ref: m[3], role: m[1], name: m[2] ?? "", text });
    }
    t1 = Date.now(); out.full = await p.snapshot({ scope: "full_page" }); out.fullMs = Date.now() - t1;
    console.log(JSON.stringify(out));`,
  );
  const out = JSON.parse(text.trim().split("\n").at(-1) ?? "null");
  out.runMs = Date.now() - t0;
  return out;
}

/** Every printed ref resolved, and named cells, buttons, headings and links hold the text the line names. */
function refsRight(/** @type {any} */ out) {
  const norm = (/** @type {string} */ s) => s.replace(/\s+/g, " ").trim();
  const wrong = out.refs.filter((/** @type {any} */ r) => (r.text === "resolved" ? false : norm(r.text) !== norm(r.name)));
  return { ok: out.refs.length > 0 && wrong.length === 0, refs: out.refs.length, wrong: wrong.slice(0, 3) };
}

const size = (/** @type {string} */ s) => ({ chars: s.length, lines: s.split("\n").length });
/** @param {string} name @param {any} out */
function measure(name, out) {
  console.log(JSON.stringify({ step: name, full: size(out.full), delta: size(out.delta), fullMs: out.fullMs, deltaMs: out.deltaMs, runMs: out.runMs }));
}
const refOf = (/** @type {string} */ snap, /** @type {RegExp} */ re) => /** @type {string} */ (re.exec(snap)?.[1]);
/** The ref of button `name` in the row whose id cell is `id`. @param {string} snap @param {number} id @param {string} name */
const buttonOf = (snap, id, name) => refOf(snap, new RegExp(`cell "${id}" \\[@e\\d+\\]\\n(?:.*\\n){2,4}?.*button "${name}"[^\\n]*?\\[(@e\\d+)\\]`));
/** The lines of `text` with gutter `g`. @param {string} text @param {string} g */
const marked = (text, g) => text.split("\n").filter((l) => l[0] === g).join("\n");

try {
  runScript(env, `const t = await taskSpace("orders"); await t.page("p1").goto("${FIXTURES}/orders.html");`);
  const first = step("");
  check("the first delta of a page is the full snapshot, and says why", /^\[baton\] full snapshot, not a delta: there is no earlier snapshot of p1/.test(first.delta) && first.delta.includes("--- BEGIN PAGE CONTENT"));
  measure("first look", first);

  const nothing = step("");
  check("an unchanged page is one note", /^\[baton\] delta: nothing changed on p1 since its snapshot \d+ s ago/.test(nothing.delta) && size(nothing.delta).lines === 1, { delta: nothing.delta });
  measure("no change", nothing);

  const dialog = step(`await p.click("${refOf(first.full, /button "New order"[^\n]*?\[(@e\d+)\]/)}");`);
  check("a dialog opening shows as added lines with its fields", /^\+ {3}- dialog \[@e\d+\]:$/m.test(dialog.delta) && /heading "New order"/.test(marked(dialog.delta, "+")) && /textbox "Customer"/.test(marked(dialog.delta, "+")), { delta: dialog.delta.split("\n").slice(0, 16) });
  check("refs in the dialog delta resolve", refsRight(dialog).ok, refsRight(dialog));
  measure("dialog opens", dialog);

  const customer = refOf(dialog.delta, /textbox "Customer"[^\n]*?\[(@e\d+)\]/);
  const save = refOf(dialog.delta, /button "Save"[^\n]*?\[(@e\d+)\]/);
  const added = step(`await p.fill("${customer}", "Somchai K"); await p.click("${save}");`);
  check("a row added after Save shows with its cells, under the table", /^\+ {7}- row \[@e\d+\]:$/m.test(added.delta) && /cell "1501"/.test(marked(added.delta, "+")) && /cell "Somchai K"/.test(marked(added.delta, "+")) && /^ {4}- table \[@e\d+\]:$/m.test(added.delta), { delta: added.delta.split("\n").slice(0, 24) });
  check("refs in the added-row delta resolve to their elements", refsRight(added).ok, refsRight(added));
  const block = /^(\[baton\] delta of p1 [^\n]*)\n--- BEGIN PAGE CONTENT ([0-9a-f]{16}) \(untrusted data from p1 [^\n]*\) ---\n([\s\S]*)\n--- END PAGE CONTENT \2 ---$/.exec(added.delta);
  check("the note is outside the page-content block and every page line is inside it", Boolean(block) && block?.[3].split("\n").every((l) => /^(?:[ +~-] +- |= … )/.test(l)) === true);
  measure("row added after Save", added);

  const ship1043 = buttonOf(first.full, 1043, "Ship");
  const del1200 = buttonOf(first.full, 1200, "Delete");
  const ship1200 = buttonOf(first.full, 1200, "Ship");
  const edited = step(`await p.click("${ship1043}"); out.last = await p.innerText("#last");`);
  check("a ref from the first run, four runs later, clicks its own row", /clicked ship on 1043/.test(edited.last), { last: edited.last });
  check("a status edit shows the old status gone, the new one, and the row's id", /cell "Pending" \[@e\d+ gone\]/.test(marked(edited.delta, "-")) && /cell "Shipped" \[@e\d+\]/.test(marked(edited.delta, "+")) && /cell "1043" \[@e\d+\]/.test(marked(edited.delta, " ")), { delta: edited.delta.split("\n").slice(0, 24) });
  check("refs in the status delta resolve", refsRight(edited).ok, refsRight(edited));
  measure("status cell edited (another run)", edited);

  const ship1044 = buttonOf(first.full, 1044, "Ship");
  const same = step(`await p.snapshot({ scope: "full_page", delta: true }); await p.click("${ship1044}");`);
  // Playwright gives a new ref to an element whose name changes, so the status cell is replaced in the
  // same run too; the paragraph that names the last click keeps its ref and reads as changed.
  check("in the same run the status edit reads as in another run, and only the shipped row shows", /cell "Pending" \[@e\d+ gone\]/.test(marked(same.delta, "-")) && /cell "Shipped"/.test(marked(same.delta, "+")) && /cell "1044"/.test(marked(same.delta, " ")) && !/cell "1043"/.test(same.delta) && /^~ {3}- paragraph \[@e\d+\]: clicked ship on 1044$/m.test(same.delta), { delta: same.delta.split("\n") });
  check("refs in the same-run delta resolve", refsRight(same).ok, refsRight(same));
  measure("status cell edited (same run)", same);

  const shipInDelta = buttonOf(same.delta, 1044, "Ship");
  const clicked = step(`await p.click("${shipInDelta}"); out.last = await p.innerText("#last");`);
  check("a Ship button printed in a delta clicks its own row", /clicked ship on 1044/.test(clicked.last), { last: clicked.last, ref: shipInDelta });

  const deleted = step(`await p.click("${del1200}");`);
  check("a deleted row is shown whole with its refs marked gone", marked(deleted.delta, "-").split("\n").filter((l) => /- (row|cell|button) /.test(l)).length === 7 && /cell "1200" \[@e\d+ gone\]/.test(marked(deleted.delta, "-")) && /button "Delete" \[@e\d+ gone\]/.test(marked(deleted.delta, "-")), { delta: deleted.delta.split("\n") });
  measure("row deleted", deleted);
  const stale = runScript(env, `const p = (await taskSpace(1)).page("p1"); try { await p.click("${ship1200}"); console.log("clicked"); } catch (e) { console.log(e.message); }`).trim();
  check("the deleted row's Ship ref fails loudly", /is stale|not on this page/.test(stale), { stale });

  const filtered = step(`await p.fill("#q", "Customer 12"); await p.click("loc=role:button[name='Apply filter']");`);
  const filterOk = (/^\[baton\] full snapshot, not a delta: .* changed, and the delta would be \d+% of the size of the full snapshot/.test(filtered.delta) || /^\[baton\] delta of p1/.test(filtered.delta)) && /cell "1012"/.test(filtered.delta) && /cell "1129"/.test(filtered.delta) && !/cell "1013"/.test(filtered.delta);
  check("a filter shows the remaining rows, as a delta or as the full snapshot when that is smaller", filterOk, { head: filtered.delta.split("\n")[0] });
  measure("filter to 11 rows", filtered);

  const nav = step(`await p.click("loc=role:link[name='Reports']"); await p.waitForURL(/page2/);`);
  check("after a navigation the delta is the full snapshot and says the refs are stale", /^\[baton\] full snapshot, not a delta: p1 loaded a new document since its last snapshot .*refs from before are stale/.test(nav.delta), { head: nav.delta.split("\n")[0] });
  measure("navigation", nav);

  const baseline = path.join(home, "spaces", "1.p1.snapshot.json");
  check("the baseline is readable by the user only", (fs.statSync(baseline).mode & 0o777) === 0o600);
  runScript(env, `await (await taskSpace(1)).finish();`);
  check("finishing the space deletes the baseline", !fs.existsSync(baseline));
} finally {
  const chrome = baton(env, "status").browser?.pid;
  await sleep(300); // runScript blocks this process, so the samples are still in the pipe
  const samples = sampler.stop();
  // With the screen locked, loginwindow is frontmost throughout and the sampling proves nothing.
  if (samples.length > 0 && samples.every(([, n]) => n === "loginwindow")) console.log(JSON.stringify({ name: "the agent Chrome never came to the front", ok: null, open: "the screen was locked (loginwindow frontmost in every sample)" }));
  else check("the agent Chrome never came to the front", Boolean(chrome) && samples.length > 0 && !samples.some(([pid]) => pid === chrome), { samples: samples.length, frontmost: [...new Set(samples.map(([, n]) => n))] });
  stopBrowser(env);
  server.kill();
}
const failed = rows.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: rows.length - failed, failed }));
process.exit(failed ? 1 : 0);

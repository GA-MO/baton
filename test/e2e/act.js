// @ts-check
// Phase 7 end to end against a real agent Chrome and fixtures/search.html, which is shaped like the
// real back office from the benchmark: a search that answers after 0.9 s, a form that collapses with a
// hidden "Rounds" label in it, a "Rounds" column header, and a modal that re-wraps the page. Each step
// is a new `baton run` with no sleeps, as an agent would write it.
// Prints one JSON line per check; exits 1 if any check fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9561 FIXTURE_PORT=9562 node test/e2e/act.js
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { BATON, FIXTURES, baton, fixtureServer, frontmost, runScript, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, env } = scratchEnv();
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const server = await fixtureServer();
const sampler = frontmost(path.dirname(home));

/** Runs `body` on space 1's p1 and returns what it printed as JSON on its last line. @param {string} body */
function step(body) {
  const t0 = Date.now();
  const out = runScript(env, `const t = await taskSpace(1); const p = t.page("p1"); const out = {};\n${body}\nconsole.log(JSON.stringify(out));`);
  return { ...JSON.parse(out.trim().split("\n").at(-1) ?? "null"), runMs: Date.now() - t0 };
}
const attempt = (/** @type {string} */ call) => `try { out.receipt = await ${call}; } catch (e) { out.code = e.code; out.error = e.message; }`;

try {
  runScript(env, `const t = await taskSpace("plans"); console.log(t.spaceId);`);
  const opened = step(`out.receipt = await p.goto("${FIXTURES}/search.html"); out.field = await p.click("#plan"); out.snap = await p.snapshot({ scope: "full_page", delta: true });`);
  check("goto settles and reports it", opened.receipt.settled?.busy === undefined && typeof opened.receipt.settled?.ms === "number", { settled: opened.receipt.settled });
  check("a click into a plain text field does not wait for the page", opened.field.settled === undefined, { receipt: opened.field });

  const searched = step(`await p.fill("#plan", "PL-2026-0911"); out.receipt = await p.click("text=Search"); out.snap = await p.snapshot({ scope: "full_page" });`);
  check(
    "a search click returns after its request answers, and the snapshot right after it shows the results",
    searched.receipt.settled?.ms >= 850 && !searched.receipt.settled.busy && /cell "PL-2026-0911"/.test(searched.snap),
    { settled: searched.receipt.settled, runMs: searched.runMs },
  );

  const gone = step(attempt(`p.click("text=Plan number", { timeout: 800 })`));
  check("text in the collapsed form is reported hidden", gone.code === "not-actionable" && /matches 1 element, which is hidden: <label> "Plan number"/.test(gone.error), { error: gone.error });

  const dialog = step(`out.receipt = await p.click("#open"); out.snap = await p.snapshot({ scope: "full_page", delta: true });`);
  check("the click that opens the dialog counts it in the receipt after its request", dialog.receipt.dialogs?.to === 1, { receipt: dialog.receipt });
  check("the delta after the dialog opened shows the dialog alone", /^\[baton\] a dialog opened on p1/.test(dialog.snap) && /dialog "Plan details"/.test(dialog.snap) && !/heading "Find a plan"/.test(dialog.snap), {
    head: dialog.snap.split("\n")[0].slice(0, 120),
    lines: dialog.snap.split("\n").length,
  });

  const hidden = step(attempt(`p.click('text="Rounds" >> nth=0', { timeout: 1500 })`));
  check("text= skips the hidden label; the visible header behind the dialog fails, naming what covers it and the dialog scope", hidden.code === "not-actionable" && /^no actionable element for .*: <th> "Rounds" is covered by <div/.test(hidden.error) && !/role=tab/.test(hidden.error) && /loc=role:dialog >> text="Rounds"/.test(hidden.error), {
    error: hidden.error,
  });

  const scoped = step(`out.receipt = await p.click('loc=role:dialog >> text="Rounds"'); out.panel = await p.innerText("loc=role:tabpanel");`);
  check("a chain scoped to the dialog clicks the tab, and the panel's slow content is there right after", scoped.receipt.settled?.ms >= 650 && /RD-2026-0144/.test(scoped.panel), { settled: scoped.receipt.settled });

  const disabled = step(attempt(`p.click("#skip", { timeout: 1000 })`));
  check("a disabled button says it is disabled, and nothing was sent", disabled.code === "not-actionable" && /<button#skip> "Skip next round" is disabled/.test(disabled.error) && /Nothing was sent/.test(disabled.error), { error: disabled.error });

  // Refs from an earlier run, at the default timeout: a blocked element is reported at once, not after 10 s.
  const refs = step(`const s = await p.snapshot({ scope: "full_page" }); out.skip = /button "Skip next round" \\[disabled\\] \\[@(e\\d+)\\]/.exec(s)?.[1]; out.header = /columnheader "Rounds" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  const disabledRef = step(attempt(`p.click("@${refs.skip}")`));
  check("a disabled button's ref says it is disabled within 2.5 s, not 10 s", disabledRef.code === "not-actionable" && /<button#skip> "Skip next round" is disabled/.test(disabledRef.error) && disabledRef.runMs < 2500, { error: disabledRef.error, runMs: disabledRef.runMs });
  const coveredRef = step(attempt(`p.click("@${refs.header}")`));
  check("a covered header's ref names what covers it within 2.5 s, not 10 s", coveredRef.code === "not-actionable" && /<th> "Rounds" is covered by <div/.test(coveredRef.error) && coveredRef.runMs < 2500, { error: coveredRef.error, runMs: coveredRef.runMs });

  const none = step(attempt(`p.click("text=No such thing", { timeout: 500 })`));
  check("a selector that matches nothing says so", none.code === "not-actionable" && /nothing on the page matches it/.test(none.error), { error: none.error });

  const waited = step(attempt(`p.click("@${refs.header}", { timeout: 2500 })`));
  check("an explicit timeout waits that long for a covered element", waited.code === "not-actionable" && /within 2500 ms: <th> "Rounds" is covered by/.test(waited.error) && waited.runMs >= 2500, { error: waited.error, runMs: waited.runMs });

  const shadow = step(`await p.goto("${FIXTURES}/shadow.html"); ${attempt(`p.click("text=Join")`)}`);
  check("a disabled button inside a shadow root is disabled, not covered by its host", shadow.code === "not-actionable" && /<button#join> "Join" is disabled/.test(shadow.error) && !/covered/.test(shadow.error), { error: shadow.error });

  // A run that deleted the item a ref named, and ended without a snapshot: the next run must not take
  // the next item's Delete, a new element in the same place, for it.
  const queue = step(`await p.goto("${FIXTURES}/queue.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  step(`await p.click("@${queue.del}");`);
  const again = step(`${attempt(`p.click("@${queue.del}")`)} out.deleted = await p.evaluate(() => window.deleted);`);
  check("a ref whose element an earlier run deleted is stale in the next run, not the next item", /stale|not on this page/.test(again.error ?? "") && JSON.stringify(again.deleted) === '["Report A"]', { error: again.error, deleted: again.deleted });

  // The same, when the run that deleted it took its own snapshot first, and when it finished the space
  // with the page kept for the user.
  const own = step(`await p.goto("${FIXTURES}/queue.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1]; await p.click("@" + out.del);`);
  const ownAgain = step(`${attempt(`p.click("@${own.del}")`)} out.deleted = await p.evaluate(() => window.deleted);`);
  check("a ref whose element the run that took the snapshot deleted is stale in the next run", /stale|not on this page/.test(ownAgain.error ?? "") && JSON.stringify(ownAgain.deleted) === '["Report A"]', { error: ownAgain.error, deleted: ownAgain.deleted });
  const kept = JSON.parse(runScript(env, `const t = await taskSpace("kept queue"); const p = t.page("p1"); await p.goto("${FIXTURES}/queue.html"); const s = await p.snapshot(); console.log(JSON.stringify({ id: t.spaceId, del: /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1] }));`).trim().split("\n").at(-1) ?? "{}");
  runScript(env, `const t = await taskSpace(${kept.id}); await t.page("p1").click("@${kept.del}"); await t.finish({ keep: ["p1"] });`);
  const keptAgain = JSON.parse(runScript(env, `const t = await takeOverTaskSpace(${kept.id}); const p = t.page("p1"); const out = {}; ${attempt(`p.click("@${kept.del}")`)} out.deleted = await p.evaluate(() => window.deleted); await t.finish({ keep: [] }); console.log(JSON.stringify(out));`).trim().split("\n").at(-1) ?? "{}");
  check("finish({ keep }) keeps what the run learned: the deleted item's ref is stale after a take-over", /stale|not on this page/.test(keptAgain.error ?? "") && JSON.stringify(keptAgain.deleted) === '["Report A"]', { error: keptAgain.error, deleted: keptAgain.deleted });

  // When the end-of-run snapshot cannot finish, the names the run used are dropped, not left to a descriptor.
  const busy = step(`await p.goto("${FIXTURES}/queue-busy.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  const busyClick = step(`await p.click("@${busy.del}");`);
  await sleep(3000);
  const busyAgain = step(`${attempt(`p.click("@${busy.del}")`)} out.deleted = await p.evaluate(() => window.deleted);`);
  check("when the run's end snapshot times out, its used refs are stale in the next run", busyClick.runMs >= 2000 && /stale|not on this page/.test(busyAgain.error ?? "") && JSON.stringify(busyAgain.deleted) === '["Report A"]', { runMs: busyClick.runMs, error: busyAgain.error, deleted: busyAgain.deleted });

  // A run killed right after the action, before it could write what became of the ref.
  const killed = step(`await p.goto("${FIXTURES}/queue.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  try {
    runScript(env, `const t = await taskSpace(1); const p = t.page("p1"); await p.click("@${killed.del}"); process.kill(process.pid, "SIGKILL");`);
  } catch {}
  const killedAgain = step(`${attempt(`p.click("@${killed.del}")`)} out.deleted = await p.evaluate(() => window.deleted);`);
  check("a ref used by a run that was killed after its click is stale in the next run", /stale|not on this page/.test(killedAgain.error ?? "") && JSON.stringify(killedAgain.deleted) === '["Report A"]', { error: killedAgain.error, deleted: killedAgain.deleted });

  // A run cut off by its --timeout while the delete it asked for is still on its way.
  const slow = step(`await p.goto("${FIXTURES}/queue-slow.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  try {
    execFileSync(process.execPath, [BATON, "run", "--timeout", "2000"], { env, input: `const p = (await taskSpace(1)).page("p1"); await p.click("@${slow.del}"); await new Promise((r) => setTimeout(r, 10_000));`, stdio: "pipe" });
  } catch {}
  await sleep(2000);
  const slowAgain = step(`${attempt(`p.click("@${slow.del}")`)} await new Promise((r) => setTimeout(r, 3500)); out.deleted = await p.evaluate(() => window.deleted);`);
  check("a ref used by a run cut off by its timeout is stale in the next run", /stale|not on this page/.test(slowAgain.error ?? "") && JSON.stringify(slowAgain.deleted) === '["Report A"]', { error: slowAgain.error, deleted: slowAgain.deleted });

  // A run that deleted, then left the page; the next run comes back to it.
  const left = step(`await p.goto("${FIXTURES}/queue.html"); const s = await p.snapshot(); out.del = /button "Delete" \\[@(e\\d+)\\]/.exec(s)?.[1];`);
  step(`await p.click("@${left.del}"); await p.goto("${FIXTURES}/page2.html");`);
  const back = step(`await p.evaluate(() => setTimeout(() => history.back(), 0)); await p.waitForURL(/queue/, { waitUntil: "commit" }); ${attempt(`p.click("@${left.del}")`)} out.deleted = await p.evaluate(() => window.deleted);`);
  check("a ref used by a run that then left the page is stale when the next run comes back", /stale|not on this page/.test(back.error ?? "") && JSON.stringify(back.deleted) !== '["Report A","Report B"]', { error: back.error, deleted: back.deleted });

  const wizard = step(
    `await p.goto("${FIXTURES}/frame-wizard.html"); const s = await p.snapshot(); const next = /button "Continue" \\[@(e\\d+)\\]/.exec(s)?.[1];` +
      ` await p.click("@" + next); await p.waitForFunction(() => /Step 2/.test(document.querySelector("#steps")?.contentDocument?.body?.innerText ?? ""));` +
      ` try { await p.click("@" + next); } catch (e) { out.before = e.message; }` +
      ` await p.snapshot(); try { await p.click("@" + next); } catch (e) { out.after = e.message; } out.title = await p.title();`,
  );
  check("in one run, step 1's Continue ref in an iframe is stale on step 2, before and after a snapshot", /stale/.test(wizard.before ?? "") && /stale|not on this page/.test(wizard.after ?? "") && wizard.title === "Wizard", { before: wizard.before, after: wizard.after, title: wizard.title });

  const frame = step(
    `await p.goto("${FIXTURES}/frame-buy.html"); const s = await p.snapshot(); const buy = /button "Buy" \\[@(e\\d+)\\]/.exec(s)?.[1];` +
      ` await p.click("@" + buy); await p.waitForFunction(() => /Delete account/.test(document.querySelector("#pay")?.contentDocument?.body?.innerText ?? "")); await p.snapshot();` +
      ` ${attempt(`p.click("@" + buy)`)} out.title = await p.title();`,
  );
  check("in one run, an iframe ref is stale after the frame navigates, not the button that took its number", /stale|not on this page/.test(frame.error ?? "") && frame.title === "Checkout", { error: frame.error, title: frame.title });

  const runs = await Promise.all(
    Array.from({ length: 6 }, (_, i) => new Promise((resolve) => {
      const child = spawn(process.execPath, [BATON, "run"], { env, stdio: ["pipe", "pipe", "pipe"] });
      let text = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (text += d));
      child.on("close", (code) => resolve({ i, code, text: text.trim().slice(-200) }));
      child.stdin.end(`const t = await taskSpace("parallel ${i}"); const p = t.page("p1"); await p.goto("${FIXTURES}/form.html?run=${i}"); console.log(await p.url()); await t.finish({ keep: [] });`);
    })),
  );
  const ownPage = (/** @type {any} */ r) => r.code === 0 && new RegExp(`form\\.html\\?run=${r.i}$`, "m").test(r.text);
  check("6 runs at once, each in a new space, all finish on their own page", runs.every(ownPage), { failed: runs.filter((r) => !ownPage(r)) });

  const frames = step(`out.receipt = await p.goto("${FIXTURES}/frames.html");`);
  check("goto a page with a cross-site iframe settles without waiting on the frame", frames.receipt.settled?.busy === undefined && frames.receipt.settled?.ms < 1000, { settled: frames.receipt.settled });

  runScript(env, `await (await taskSpace(1)).finish();`);
} finally {
  const chrome = baton(env, "status").browser?.pid;
  await sleep(300); // runScript blocks this process, so the samples are still in the pipe
  const samples = sampler.stop();
  if (samples.length > 0 && samples.every(([, n]) => n === "loginwindow")) console.log(JSON.stringify({ name: "the agent Chrome never came to the front", ok: null, open: "the screen was locked (loginwindow frontmost in every sample)" }));
  else check("the agent Chrome never came to the front", Boolean(chrome) && samples.length > 0 && !samples.some(([pid]) => pid === chrome), { samples: samples.length, frontmost: [...new Set(samples.map(([, n]) => n))] });
  stopBrowser(env);
  server.kill();
}
const failed = rows.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: rows.length - failed, failed }));
process.exit(failed ? 1 : 0);

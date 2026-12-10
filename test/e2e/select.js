// @ts-check
// selectOption() end to end against a real agent Chrome and fixtures/dropdowns.html: a <select>, the
// DOM of Radix Select and of shadcn's cmdk combobox, a list that never takes a click, a filter whose
// button shows a count, and a plain button. Each step is a new `baton run`, as an agent would write it,
// and times the selectOption call inside the run.
// Prints one JSON line per check; exits 1 if any check fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9561 FIXTURE_PORT=9562 node test/e2e/select.js
import { spawn } from "node:child_process";
import { FIXTURES, baton, fixtureServer, runScript, scratchEnv, stopBrowser } from "./harness.js";

const { env } = scratchEnv();
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const server = await fixtureServer();
/** A server that answers after 3 s, in its own process since each step blocks this one. */
const slow = spawn(process.execPath, ["-e", 'require("http").createServer((q, r) => setTimeout(() => r.end("<title>moved</title>"), 3000)).listen(0, "127.0.0.1", function () { console.log(this.address().port); })'], { stdio: ["ignore", "pipe", "inherit"] });
const slowPort = Number(await new Promise((ok) => slow.stdout?.once("data", (d) => ok(String(d).trim()))));

/** @param {string} body */
function step(body) {
  const out = runScript(env, `const t = await taskSpace(1); const p = t.page("p1"); const out = {};\n${body}\nconsole.log(JSON.stringify(out));`);
  return JSON.parse(out.trim().split("\n").at(-1) ?? "null");
}

/** @param {string} target @param {unknown} value @param {string} [before] @param {{ timeout?: number }} [options] */
function select(target, value, before = "", options = {}) {
  return step(
    `await p.keyboard.press("Escape"); ${before}
    const t0 = Date.now();
    try { out.receipt = await p.selectOption(${JSON.stringify(target)}, ${JSON.stringify(value)}, ${JSON.stringify(options)}); } catch (e) { out.code = e.code; out.error = e.message; }
    out.ms = Date.now() - t0;
    out.picked = await p.evaluate(() => window.picked);
    out.listOpen = await p.evaluate(() => [...document.querySelectorAll("[role=listbox]")].some((l) => l.checkVisibility() && !l.closest("[data-state=closed]")));`,
  );
}

const UNDER_A_WAIT_MS = 2_500;
const pass = (/** @type {any} */ r, /** @type {string} */ key, /** @type {unknown} */ want) =>
  r.code === undefined && JSON.stringify(r.picked[key]) === JSON.stringify(want) && r.ms < UNDER_A_WAIT_MS;

try {
  runScript(env, `await taskSpace("dropdowns");`);
  step(`await p.goto("${FIXTURES}/dropdowns.html");`);

  const value = select("#fruit", "b");
  check("a <select> takes a value", pass(value, "fruit", "b"), { ms: value.ms, error: value.error });
  const label = select("#fruit", { label: "Cherry" });
  check("a <select> takes { label }", pass(label, "fruit", "c"), { ms: label.ms, error: label.error });
  const index = select("#fruit", { index: 0 });
  check("a <select> takes { index }", pass(index, "fruit", "a"), { ms: index.ms, error: index.error });
  const many = select("#sizes", ["S", "L"]);
  check("a <select multiple> takes an array", pass(many, "sizes", ["S", "L"]), { ms: many.ms, error: many.error });
  const none = select("#sizes", null);
  check("a <select multiple> takes null and clears", pass(none, "sizes", []), { ms: none.ms, error: none.error });

  const durian = select("#fruit", "Durian");
  check(
    "a value the <select> lacks is not-actionable at once, listing the options",
    durian.code === "not-actionable" && durian.ms < 1000 && /Options: "Apple" \(value "a"\), "Banana" \(value "b"\), "Cherry" \(value "c"\)/.test(durian.error) && durian.picked.fruit === "a",
    { ms: durian.ms, code: durian.code, error: durian.error },
  );

  const wrapped = select("text=Pick a fruit", "Cherry");
  check("a <label> around a <select> picks in it, as Playwright does", pass(wrapped, "wrapped", "Cherry"), { ms: wrapped.ms, error: wrapped.error });
  const late = select("#city", "Chiang Mai", `await p.evaluate(() => setTimeout(() => document.getElementById("city").add(new Option("Chiang Mai")), 300));`);
  check("an option a fetch adds 0.3 s later is still picked", pass(late, "city", "Chiang Mai"), { ms: late.ms, error: late.error });
  const menu = select("#menu", "Delete");
  check("a menu button (aria-haspopup=true) is not a dropdown: not-actionable at once, nothing clicked", menu.code === "not-actionable" && /click it, then click the option/.test(menu.error) && menu.picked.menu === undefined && menu.ms < UNDER_A_WAIT_MS, { ms: menu.ms, error: menu.error });

  const ref = step(`out.ref = /combobox "Status[^"]*" \\[@(e\\d+)\\]/.exec(await p.snapshot({ scope: "full_page" }))?.[1];`).ref;
  const radix = select(`@${ref}`, "Paid");
  check("Radix Select by its snapshot ref: one call picks the option and closes the list", pass(radix, "status", "Paid") && radix.receipt.selected === "Paid" && !radix.listOpen, { ms: radix.ms, receipt: radix.receipt, error: radix.error });

  const country = select("#country", "Country 55");
  check("Radix Select of 60: an option past the scroll is found and picked", pass(country, "country", "Country 55") && !country.listOpen, { ms: country.ms, error: country.error });

  const garden = select("#category", "Garden");
  check("shadcn combobox (cmdk): one call picks the option, and its closing popover is not counted as a dialog", pass(garden, "category", "Garden") && garden.receipt.selected === "Garden" && garden.receipt.dialogs === undefined && !garden.listOpen, { ms: garden.ms, receipt: garden.receipt, error: garden.error });

  const listbox = select("loc=role:listbox", "Shipped", `await p.click("#status");`);
  check("on a list the agent opened, the listbox picks the option", pass(listbox, "status", "Shipped") && !listbox.listOpen, { ms: listbox.ms, error: listbox.error });

  const option = select('loc=role:option[name="Pending"]', "Refunded", `await p.click("#status");`);
  check("on a list the agent opened, an option picks the option named", pass(option, "status", "Refunded") && !option.listOpen, { ms: option.ms, error: option.error });

  const search = select("[cmdk-input]", "Bath", `await p.click("#category");`);
  check("on a cmdk list the agent opened, its search box picks the option", pass(search, "category", "Bath") && !search.listOpen, { ms: search.ms, error: search.error });

  const thai = select("#category", "ใช้ในบ้าน");
  check("a Thai option is found by part of its name", pass(thai, "category", "ของใช้ในบ้าน") && thai.receipt.selected === "ของใช้ในบ้าน", { ms: thai.ms, receipt: thai.receipt, error: thai.error });

  const again = select("#category", "ของใช้ในบ้าน");
  check(
    "the option a cmdk combobox already shows is not clicked again, so it is not cleared, and the list is closed",
    pass(again, "category", "ของใช้ในบ้าน") && again.receipt.unchanged === true && !again.listOpen,
    { ms: again.ms, receipt: again.receipt, error: again.error },
  );
  const already = select("#status", "Refunded");
  check("the option Radix already marks checked is left alone, and the list is closed", pass(already, "status", "Refunded") && already.receipt.unchanged === true && !already.listOpen, { receipt: already.receipt, error: already.error });

  const quick = select("#category", "Garage", `await p.click("#category"); await p.evaluate(() => document.querySelector('[cmdk-item][data-value="Kitchen"]').click());`);
  check("a pick right after the last one, while its popover still plays its exit, opens the list anew", pass(quick, "category", "Garage") && quick.receipt.selected === "Garage", { ms: quick.ms, receipt: quick.receipt, error: quick.error });
  const zw = select("#category", "กรุงเทพมหานคร");
  check("an option with a zero-width space between Thai words is found by the name the agent reads", pass(zw, "category", "กรุงเทพ\u200bมหานคร") && zw.receipt.selected === "กรุงเทพมหานคร", { ms: zw.ms, receipt: zw.receipt, error: zw.error });
  const byLabel = select("label[for=category]", "Office");
  check("a <label for> a combobox picks from that combobox", pass(byLabel, "category", "Office") && !byLabel.listOpen, { ms: byLabel.ms, error: byLabel.error });

  const customer = select("#customer", "Customer 77");
  check("a name the list has not rendered is typed in its text box, then picked", pass(customer, "customer", "Customer 77") && customer.receipt.selected === "Customer 77" && customer.receipt.confirmed === undefined && !customer.listOpen, { ms: customer.ms, receipt: customer.receipt, error: customer.error });

  const nobody = select("#customer", "Nobody");
  const kept = step(`out.value = await p.evaluate(() => document.getElementById("customer").value);`);
  check("a name no option has leaves the text box as it was", nobody.code === "not-actionable" && /no option "Nobody": typing it in the search box left no options\. Baton closed the list it opened/.test(nobody.error) && !nobody.listOpen && kept.value === "Customer 77", { error: nobody.error, value: kept.value });

  const hidden = step(`try { await p.selectOption("#hidden", "One", { timeout: 500 }); } catch (e) { out.code = e.code; out.error = e.message; }`);
  check("a hidden <select> is not-actionable, as before", hidden.code === "not-actionable" && /which is hidden/.test(hidden.error), { error: hidden.error });

  const missing = select("#status", "Lost");
  check(
    "a name the list lacks is not-actionable, lists the options and closes the list Baton opened",
    missing.code === "not-actionable" && /^In the list of "#status": no option "Lost"\. Options: "Pending", "Paid", "Shipped", "Refunded"\. Baton closed the list it opened; nothing was chosen\.$/.test(missing.error) && !missing.listOpen && missing.picked.status === "Refunded",
    { error: missing.error },
  );
  const ambiguous = select("#category", "gar");
  check("a name that matches two options asks for the full name", ambiguous.code === "not-actionable" && /"gar" matches 2 options \("Garden", "Garage"\)/.test(ambiguous.error) && !ambiguous.listOpen, { error: ambiguous.error });
  const byIndex = select("#status", { index: 1 });
  check("a custom dropdown refuses { index } before opening it", byIndex.code === "not-actionable" && /one option, by its name/.test(byIndex.error) && !byIndex.listOpen && byIndex.picked.status === "Refunded", { error: byIndex.error });

  const blank = select("#status", { label: "  " });
  check("a custom dropdown refuses a blank name before opening it", blank.code === "not-actionable" && /one option, by its name/.test(blank.error) && !blank.listOpen, { error: blank.error });

  const inner = select("#status > span", "Paid");
  check("the text inside a dropdown's button picks from that dropdown", pass(inner, "status", "Paid") && inner.receipt.selected === "Paid" && !inner.listOpen, { ms: inner.ms, receipt: inner.receipt, error: inner.error });

  const save = select("#save", "Paid");
  check(
    "a plain button is not-actionable and says to click it, not effect-unknown",
    save.code === "not-actionable" && /<button#save> "Save", not a <select>, a combobox or a list of options\. If clicking it opens a list, click it, then click the option/.test(save.error) && save.picked.saved === undefined,
    { error: save.error },
  );

  const counted = select("#filters", "Open");
  check("a list that closes on a button showing no name is picked but not confirmed", pass(counted, "filters", "Open") && counted.receipt.selected === "Open" && counted.receipt.confirmed === false, { ms: counted.ms, receipt: counted.receipt, error: counted.error });

  const mui = select("#mui", "Kyoto");
  check("MUI Autocomplete: one call picks the option", pass(mui, "mui", "Kyoto") && mui.receipt.selected === "Kyoto" && !mui.listOpen, { ms: mui.ms, receipt: mui.receipt, error: mui.error });
  const muiNone = select("#mui", "Nobody");
  const muiKept = step(`out.value = await p.evaluate(() => document.getElementById("mui").value);`);
  check(
    "MUI Autocomplete removes its list when the text matches nothing: not-actionable, the text box as it was",
    muiNone.code === "not-actionable" && /no option "Nobody": typing it in the search box left no options\. Baton closed the list it opened/.test(muiNone.error) && muiKept.value === "Kyoto" && !muiNone.listOpen,
    { ms: muiNone.ms, error: muiNone.error, value: muiKept.value },
  );

  const plan = select("#plan", "Pro");
  check("Headless UI Listbox, whose button names its list only while open: one call picks the option", pass(plan, "plan", "Pro") && plan.receipt.selected === "Pro" && !plan.listOpen, { ms: plan.ms, receipt: plan.receipt, error: plan.error });
  const planAgain = select("#plan", "Pro");
  check("Headless UI Listbox: the option already chosen is left alone and the list closed", planAgain.code === undefined && planAgain.receipt.unchanged === true && !planAgain.listOpen, { ms: planAgain.ms, receipt: planAgain.receipt, error: planAgain.error });
  const tooltip = select("#plan", "Team");
  check("an option that is also a Tooltip trigger (data-state=closed) is still an option", pass(tooltip, "plan", "Team"), { ms: tooltip.ms, error: tooltip.error });
  const gold = select("#plan", "Gold");
  check("Headless UI Listbox: a name it lacks is not-actionable and the list closed", gold.code === "not-actionable" && /no option "Gold"\. Options: "Free", "Pro", "Team"/.test(gold.error) && !gold.listOpen, { error: gold.error });

  const disabled = select("#tier", "Enterprise");
  check(
    "a disabled <select> option is not-actionable within a second, not effect-unknown after 10 s",
    disabled.code === "not-actionable" && /the option "Enterprise" in the <select> "#tier" is disabled/.test(disabled.error) && disabled.ms < UNDER_A_WAIT_MS && disabled.picked.tier === undefined,
    { ms: disabled.ms, error: disabled.error },
  );
  const legacy = select("#tier", { label: "Classic" });
  check("an option in a disabled <optgroup> is disabled too", legacy.code === "not-actionable" && /"Classic" .* is disabled/.test(legacy.error), { ms: legacy.ms, error: legacy.error });
  const team = select("#tier", "Team");
  check("an option marked aria-disabled is not-actionable at once, as Playwright counts it disabled", team.code === "not-actionable" && /the option "Team" .* is disabled/.test(team.error) && team.ms < UNDER_A_WAIT_MS, { ms: team.ms, error: team.error });
  const labs = select("#tier", "Labs");
  check("an option under an aria-disabled <optgroup> is disabled too", labs.code === "not-actionable" && /the option "Labs" .* is disabled/.test(labs.error) && labs.ms < UNDER_A_WAIT_MS, { ms: labs.ms, error: labs.error });
  const preview = select("#tier", "Preview");
  check("aria-disabled=false on the option wins over its <optgroup>, as in Playwright", pass(preview, "tier", "Preview"), { ms: preview.ms, error: preview.error });
  const district = select("#district", "Bang Rak", `await p.evaluate(() => setTimeout(() => document.getElementById("district").removeAttribute("aria-disabled"), 1000));`);
  check("a <select> marked aria-disabled that a fetch enables 1 s later is waited for and picked, as Playwright does", pass(district, "district", "Bang Rak") && district.ms >= 900, { ms: district.ms, error: district.error });
  const pro = select("#tier", "Pro");
  check("an enabled option next to disabled ones is picked", pass(pro, "tier", "Pro"), { ms: pro.ms, error: pro.error });

  const stuck = select("#priority", "High");
  check("a list that never takes the click is not-selected, not effect-unknown", stuck.code === "not-selected" && /"High"/.test(stuck.error) && stuck.picked.priority === undefined, { ms: stuck.ms, error: stuck.error });

  const popClosed = step(`out.receipt = await p.click("#close-pop");`);
  check("receipt: a popup closing (data-state=closed) and leaving with its focus guards does not hold the settle", popClosed.receipt?.settled?.ms < 240 && popClosed.receipt.dialogs?.to === 0, { receipt: popClosed.receipt });
  const grew = step(`out.receipt = await p.click("#grow");`);
  check("receipt: changes inside a Collapsible at rest (data-state=closed) are still waited for", grew.receipt?.settled?.ms >= 330, { receipt: grew.receipt });
  const dismissed = step(`out.receipt = await p.click("#dismiss"); out.gone = await p.evaluate(() => !document.getElementById("banner"));`);
  check("receipt: removing a banner whose button is a Tooltip trigger at rest is still waited for", dismissed.receipt?.settled?.ms >= 250 && dismissed.gone === true, { receipt: dismissed.receipt });

  const leaves = select(
    "#status",
    "Shipped",
    `await p.evaluate(() => document.addEventListener("pointerup", (e) => { if (!e.target.closest?.("[role=option]")) return; e.stopPropagation(); location.href = location.pathname + "?moved"; }, true));`,
  );
  const moved = step(`out.url = await p.url();`);
  check("a pick that loads a new page is selected but not confirmed, not not-selected", leaves.code === undefined && leaves.receipt?.selected === "Shipped" && leaves.receipt.confirmed === false && moved.url.endsWith("?moved") && leaves.ms < UNDER_A_WAIT_MS, { ms: leaves.ms, receipt: leaves.receipt, error: leaves.error, url: moved.url });

  const stalled = step(
    `await p.keyboard.press("Escape");
    await p.evaluate((url) => document.addEventListener("pointerup", (e) => { if (!e.target.closest?.("[role=option]")) return; e.stopPropagation(); location.href = url; }, true), "http://127.0.0.1:${slowPort}/");
    const t0 = Date.now();
    try { out.receipt = await p.selectOption("#status", "Refunded", { timeout: 2000 }); } catch (e) { out.code = e.code; out.error = e.message; }
    out.ms = Date.now() - t0;`,
  );
  check(
    "a pick whose click starts a navigation slower than the timeout is selected but not confirmed, not an error",
    stalled.code === undefined && stalled.receipt?.selected === "Refunded" && stalled.receipt.confirmed === false && stalled.ms < 5_000,
    { ms: stalled.ms, receipt: stalled.receipt, code: stalled.code, error: stalled.error },
  );

  runScript(env, `await (await taskSpace(1)).finish({ keep: [] });`);
} finally {
  if (baton(env, "status").browser) stopBrowser(env);
  server.kill();
  slow.kill();
}
const failed = rows.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: rows.length - failed, failed }));
process.exit(failed ? 1 : 0);

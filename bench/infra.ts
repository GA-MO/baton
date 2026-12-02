import path from "node:path";
import { AB, BATON, BATON_HOME_DIR, BATON_JS, LABEL, NODE, RESULTS, S, STATE, abEnv, bEnv, exec, gitHead, load } from "./env.ts";

const spawnAsync = async (cmd: string[], env: Record<string, string | undefined>, stdin?: string) => {
  const t = performance.now();
  const p = Bun.spawn(cmd, { env, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  await p.exited;
  return { ms: performance.now() - t, out };
};
const med = (xs: number[]) => Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0);
const times = (n: number, f: () => number) => med(Array.from({ length: n }, f));
const report: Record<string, unknown> = { meta: { label: LABEL, head: gitHead(), date: new Date().toISOString(), loadStart: load() } };
exec([AB, "close", "--all"], abEnv);

const space = Number(exec([...BATON, "run"], bEnv, `const t = await taskSpace("infra"); await t.page("p1").goto("${S}/form.html"); console.log(t.spaceId)`).out.trim().split("\n").pop());
exec([AB, "--session", "infra", "open", `${S}/form.html`], abEnv);

report.overhead = {
  bunSpawnNoop: times(7, () => exec(["/usr/bin/true"], process.env).ms),
  batonNodeStartup: times(7, () => exec([NODE, "-e", "0"], process.env).ms),
  batonHelp: times(7, () => exec([...BATON, "help"], bEnv).ms),
  batonStatus: times(7, () => exec([...BATON, "status"], bEnv).ms),
  batonRunEmpty: times(7, () => exec([...BATON, "run", "-e", "1"], bEnv).ms),
  batonRunBindPage: times(7, () => exec([...BATON, "run"], bEnv, `const p = (await taskSpace(${space})).page("p1"); console.log(await p.url())`).ms),
  batonRunSnapshot: times(7, () => exec([...BATON, "run"], bEnv, `const p = (await taskSpace(${space})).page("p1"); console.log(await p.snapshot())`).ms),
  abGetUrl: times(7, () => exec([AB, "--session", "infra", "get", "url"], abEnv).ms),
  abSnapshot: times(7, () => exec([AB, "--session", "infra", "snapshot", "-i"], abEnv).ms),
};
report.overheadLoad = load();
console.error("overhead", report.overhead, "load", report.overheadLoad);

const prof = exec([NODE, "--cpu-prof", `--cpu-prof-dir=${path.join(STATE, "prof")}`, BATON_JS, "run", "-e", `const p = (await taskSpace(${space})).page("p1"); console.log(await p.url())`], bEnv);
report.profiled = { ms: Math.round(prof.ms), code: prof.code };

const flow = (who: "ab" | "baton", i: number) => {
  const id = `ORD-${i}`;
  if (who === "ab") {
    const sess = `par${i}`;
    return (async () => {
      const t = performance.now();
      const o = await spawnAsync([AB, "--session", sess, "batch", "--bail"], abEnv, JSON.stringify([["open", `${S}/form.html`], ["snapshot", "-i"]]));
      const tb = o.out.match(/textbox "Order ID" \[ref=(e\d+)/)?.[1];
      const bt = o.out.match(/button "Search" \[ref=(e\d+)/)?.[1];
      const a = await spawnAsync([AB, "--session", sess, "batch", "--bail"], abEnv, JSON.stringify([["fill", `@${tb}`, id], ["click", `@${bt}`], ["wait", "--text", "Status:"], ["get", "text", "#out"]]));
      return { ms: performance.now() - t, ok: a.out.includes(`shipped for ${id}`) };
    })();
  }
  return (async () => {
    const t = performance.now();
    const o = await spawnAsync([...BATON, "run"], bEnv, `const s = await taskSpace("par${i}-${Date.now()}"); const p = s.page("p1"); await p.goto("${S}/form.html"); console.log("SPACE " + s.spaceId); console.log(await p.snapshot());`);
    const sid = o.out.match(/SPACE (\d+)/)?.[1];
    const tb = o.out.match(/textbox "Order ID" \[@(e\d+)\]/)?.[1];
    const bt = o.out.match(/button "Search" \[@(e\d+)\]/)?.[1];
    const a = await spawnAsync([...BATON, "run"], bEnv, `const s = await taskSpace(${sid}); const p = s.page("p1"); await p.fill("@${tb}", "${id}"); await p.click("@${bt}"); console.log(await p.innerText("#out")); await s.finish({ keep: [] });`);
    return { ms: performance.now() - t, ok: a.out.includes(`shipped for ${id}`) };
  })();
};
for (const k of [1, 3, 6]) {
  for (const who of ["ab", "baton"] as const) {
    const t = performance.now();
    const rs = await Promise.all(Array.from({ length: k }, (_, i) => flow(who, i)));
    const at = load();
    report[`parallel${k}:${who}`] = { load: at, wallMs: Math.round(performance.now() - t), slowestMs: Math.round(Math.max(...rs.map((r) => r.ms))), ok: `${rs.filter((r) => r.ok).length}/${k}` };
    console.error(`parallel${k}:${who}`, report[`parallel${k}:${who}`]);
  }
}
for (let i = 0; i < 6; i++) exec([AB, "--session", `par${i}`, "close"], abEnv);

const psTree = (needle: string) => {
  const ps = exec(["ps", "-axo", "pid=,ppid=,rss=,command="], process.env).out.split("\n").filter(Boolean).map((l) => {
    const [pid, ppid, rss, ...cmd] = l.trim().split(/\s+/);
    return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss), cmd: cmd.join(" ") };
  });
  const ids = new Set(ps.filter((p) => p.cmd.includes(`--user-data-dir=${needle}`) && !p.cmd.includes("--type=")).map((p) => p.pid));
  for (let grew = true; grew; ) { grew = false; for (const p of ps) if (ids.has(p.ppid) && !ids.has(p.pid)) { ids.add(p.pid); grew = true; } }
  return Math.round(ps.filter((p) => ids.has(p.pid)).reduce((s, p) => s + p.rss, 0) / 1024);
};
const PAGES = ["https://news.ycombinator.com", "https://github.com/vercel-labs/agent-browser", "https://en.wikipedia.org/wiki/Bangkok", "https://www.npmjs.com/package/react", "https://www.apple.com/th/"];
exec([AB, "close", "--all"], abEnv);
exec([...BATON, "stop"], bEnv);
exec([AB, "--session", "mem", "open", "about:blank"], abEnv);
exec([...BATON, "run"], bEnv, `const t = await taskSpace("mem"); console.log(t.spaceId)`);
report.memIdleMB = { ab: psTree(process.env.TMPDIR + "agent-browser-chrome"), baton: psTree(BATON_HOME_DIR) };
exec([AB, "--session", "mem", "open", PAGES[0]!], abEnv);
for (const u of PAGES.slice(1)) exec([AB, "--session", "mem", "tab", "new", u], abEnv);
exec([...BATON, "run", "--timeout", "120000"], bEnv, `const t = await taskSpace("mem"); await t.page("p1").goto("${PAGES[0]}"); for (const u of ${JSON.stringify(PAGES.slice(1))}) { const p = await t.newPage(); await p.goto(u); }`);
await Bun.sleep(3000);
report.mem5PagesMB = { ab: psTree(process.env.TMPDIR + "agent-browser-chrome"), baton: psTree(BATON_HOME_DIR) };
console.error("mem", report.memIdleMB, report.mem5PagesMB);
exec([...BATON, "run"], bEnv, `await (await taskSpace("mem")).finish({ keep: [] })`);
exec([AB, "--session", "mem", "close"], abEnv);

const cold = { ab: [] as number[], baton: [] as number[] };
for (let i = 0; i < 3; i++) {
  exec([AB, "close", "--all"], abEnv);
  cold.ab.push(exec([AB, "--session", "cold", "batch"], abEnv, JSON.stringify([["open", `${S}/form.html`], ["snapshot", "-i"]])).ms);
  exec([...BATON, "stop"], bEnv);
  cold.baton.push(exec([...BATON, "run"], bEnv, `const t = await taskSpace("cold"); const p = t.page("p1"); await p.goto("${S}/form.html"); console.log(await p.snapshot()); await t.finish({ keep: [] });`).ms);
}
report.coldStartMs = { ab: med(cold.ab), baton: med(cold.baton) };
exec([AB, "close", "--all"], abEnv);

const busy: Record<string, unknown> = {};
for (const u of ["https://vercel.com", "https://pantip.com", "https://news.ycombinator.com"]) {
  const b = exec([...BATON, "run"], bEnv, `const t = await taskSpace("busy"); const p = t.page("p1"); const s = Date.now(); const r = await p.goto("${u}"); const g = Date.now() - s; const s2 = Date.now(); await p.snapshot(); console.log(JSON.stringify({ gotoMs: g, snapshotMs: Date.now() - s2, receipt: r }));`);
  const a0 = performance.now(); exec([AB, "--session", "busy", "open", u], abEnv); const ao = performance.now() - a0;
  const a1 = performance.now(); exec([AB, "--session", "busy", "snapshot", "-c"], abEnv); const as = performance.now() - a1;
  busy[u] = { baton: b.out.trim().split("\n").pop(), ab: { openMs: Math.round(ao), snapshotMs: Math.round(as) } };
}
report.busySites = busy;
exec([...BATON, "run"], bEnv, `await (await taskSpace("busy")).finish({ keep: [] }); await (await taskSpace(${space})).finish({ keep: [] }).catch(() => {});`);
exec([AB, "close", "--all"], abEnv);

(report.meta as Record<string, unknown>).loadEnd = load();
exec([...BATON, "stop"], bEnv);
await Bun.write(path.join(RESULTS, `${LABEL}-infra.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

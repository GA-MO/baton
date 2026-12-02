// Prints the markdown tables for bench/README.md from two labelled runs: bun report.ts before after
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { RESULTS } from "./env.ts";

type Agg = { ok: string; ms: number; calls: number; tokens: number; notes: string[]; extra: Record<string, number> };
type Row = { group: string; load: number[]; ab: Agg; baton: Agg };
type Suite = { meta: { label: string; head: string; date: string; n: number; loadStart: number[]; loadEnd: number[] }; scenarios: Record<string, Row> };

const [before, after] = process.argv.slice(2);
if (!before || !after) throw new Error("usage: bun report.ts <before label> <after label>");

/** Every suite file of a label (a whole run, or one file per ONLY= group), merged in scenario order. */
function suite(label: string) {
  const files = readdirSync(RESULTS).filter((f) => f.endsWith(".json") && !f.endsWith("-infra.json") && (f === `${label}.json` || f.startsWith(`${label}-`)));
  const parts = files.map((f) => JSON.parse(readFileSync(path.join(RESULTS, f), "utf8")) as Suite);
  return { metas: parts.map((p) => p.meta), scenarios: Object.assign({}, ...parts.map((p) => p.scenarios)) as Record<string, Row> };
}
const infra = (label: string) => JSON.parse(readFileSync(path.join(RESULTS, `${label}-infra.json`), "utf8"));

const A = suite(before);
const B = suite(after);
const cell = (a: Agg | undefined, key?: string) => (a ? `${a.ok} ${a.ms.toLocaleString("en")}${key && a.extra[key] !== undefined ? ` (${key} ${a.extra[key]!.toLocaleString("en")})` : ""}` : "");
const KEYS = ["gotoMs", "failMs", "clickMs"];
const keyOf = (r: Row) => KEYS.find((k) => r.baton.extra[k] !== undefined);

const heads = (s: ReturnType<typeof suite>) => [...new Set(s.metas.map((m) => m.head))].join(", ");
const loads = (s: ReturnType<typeof suite>) => s.metas.map((m) => m.loadStart[0]).concat(s.metas.map((m) => m.loadEnd[0] ?? m.loadStart[0]));
const range = (xs: number[]) => `${Math.min(...xs).toFixed(1)} to ${Math.max(...xs).toFixed(1)}`;

console.log(`Suite: ${before} at ${heads(A)}, ${after} at ${heads(B)}. Load average (1 min) ${range(loads(A))} during ${before}, ${range(loads(B))} during ${after}.\n`);
console.log(`| scenario | agent-browser | Baton ${before} | Baton ${after} |`);
console.log("|---|---|---|---|");
for (const [name, b] of Object.entries(B.scenarios)) {
  const a = A.scenarios[name];
  const key = keyOf(b);
  console.log(`| ${name} | ${cell(b.ab, key)} | ${cell(a?.baton, key)} | ${cell(b.baton, key)} |`);
}

const I = infra(before);
const J = infra(after);
console.log(`\nInfra: load average (1 min) ${I.overheadLoad?.[0] ?? I.meta.loadStart[0]} during ${before}'s overhead runs, ${J.overheadLoad?.[0] ?? J.meta.loadStart[0]} during ${after}'s.\n`);
console.log(`| measure (median ms, MB) | ${before} | ${after} |`);
console.log("|---|---|---|");
for (const k of Object.keys(J.overhead)) console.log(`| overhead ${k} | ${I.overhead[k] ?? ""} | ${J.overhead[k]} |`);
for (const k of Object.keys(J).filter((k) => k.startsWith("parallel")))
  console.log(`| ${k} wall (slowest), ok, load | ${I[k] ? `${I[k].wallMs} (${I[k].slowestMs}), ${I[k].ok}, ${I[k].load?.[0] ?? ""}` : ""} | ${J[k].wallMs} (${J[k].slowestMs}), ${J[k].ok}, ${J[k].load?.[0] ?? ""} |`);
for (const k of ["memIdleMB", "mem5PagesMB", "coldStartMs"]) console.log(`| ${k} ab / baton | ${I[k].ab} / ${I[k].baton} | ${J[k].ab} / ${J[k].baton} |`);
for (const [u, v] of Object.entries(J.busySites as Record<string, { baton: string }>)) {
  const settled = (s: string | undefined) => (s ? (JSON.parse(s).receipt?.settled ? JSON.stringify(JSON.parse(s).receipt.settled) : s.slice(0, 80)) : "");
  console.log(`| goto ${u} settled | ${settled(I.busySites[u]?.baton)} | ${settled(v.baton)} |`);
}

// Injects plausible defects into the pure UI modules one at a time and checks
// that the unit tests catch each one. Run: node app/dev/mutate.js
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

process.chdir(new URL("..", import.meta.url).pathname);

const MUTANTS = [
  ["ui/lib/status-view.js", `action: "release", label: "Return to agent"`, `action: "takeover", label: "Return to agent"`],
  ["ui/lib/status-view.js", `const GROUP_ORDER = ["waiting", "running", "idle", "stopped"];`, `const GROUP_ORDER = ["running", "waiting", "idle", "stopped"];`],
  ["ui/lib/status-view.js", `stopped: { pill: "Stopping", tone: "stopped", group: "Stopping", handoff: null, tools: [] }`, `stopped: { pill: "Stopping", tone: "stopped", group: "Stopping", handoff: null, tools: ["show", "stop"] }`],
  ["ui/lib/status-view.js", `Object.hasOwn(SPACE_STATES, space.state) ? space.state : "idle"`, `space.state`],
  ["ui/lib/status-view.js", `filter((s) => s.state === "running").length`, `filter((s) => s.state !== "idle").length`],
  ["ui/lib/status-view.js", `return new URL(page.url).host || page.url;`, `return page.url;`],
  ["ui/lib/status-view.js", `if (!lastAction) return null;`, `if (!lastAction) return "";`],
  ["ui/lib/status-view.js", `return lastAction.label || lastAction.action || null;`, `return lastAction.action;`],
  ["ui/lib/status-view.js", `helpReason: state === "waiting" ? (space.helpReason ?? null) : null`, `helpReason: space.helpReason ?? null`],
  ["ui/lib/status-view.js", `browser.state === "running" && Number.isFinite`, `Number.isFinite`],
  ["ui/lib/status-view.js", `return ["space", String(id), action, "--json"];`, `return ["space", String(id), action];`],
  ["ui/lib/status-view.js", `if (previous === null) return { entered: [], states };`, `previous ??= new Map();`],
  ["ui/lib/status-view.js", `previous.get(s.id) !== "waiting"`, `true`],
  ["ui/lib/status-view.js", `previous.get(s.id) !== "waiting"`, `previous.has(s.id) && previous.get(s.id) !== "waiting"`],
  ["ui/lib/sites.js", `parts: ["bank", "krungsri"`, `parts: ["krungsri"`],
  ["ui/lib/sites.js", `SENSITIVE.find((kind) => kind.domains.includes(d)) ?? `, ``],
  ["ui/lib/sites.js", `domain.toLowerCase()`, `domain`],
  ["ui/lib/sites.js", `parts: ["bank", "krungsri"`, `parts: ["bank", "scb", "krungsri"`],
  ["ui/lib/sites.js", `.filter(isLikelySensitive)`, ``],
  ["ui/lib/sites.js", `reason: "Passwords"`, `reason: "Mail"`],
  ["ui/lib/onboarding.js", `(profiles.find((p) => p.lastUsed) ?? profiles[0])?.dir`, `profiles[0]?.dir`],
  ["ui/lib/onboarding.js", `s.mode === "except" ? { ...s, excluded: toggled(s.excluded, e.domain) }`, `true ? { ...s, excluded: toggled(s.excluded, e.domain) }`],
  ["ui/lib/onboarding.js", `"--stop-browser", `, ``],
  ["ui/lib/onboarding.js", `(state.mode === "except" || state.included.size > 0)`, `true`],
  ["ui/lib/onboarding.js", `filter?.kind === "all" ? new Set(filter.except ?? [])`, `false ? new Set(filter.except ?? [])`],
  ["ui/lib/onboarding.js", `e.data.filter((a) => a.detected).map((a) => a.id)`, `e.data.map((a) => a.id)`],
  ["ui/lib/onboarding.js", `state.agents.map((a) => a.id).filter((id) => state.chosen.has(id))`, `[...state.chosen]`],
  ["ui/lib/onboarding.js", `start === "agents" ? "loadingAgents" : "loadingProfiles"`, `"loadingProfiles"`],
  ["ui/lib/onboarding.js", `importing: "sites",`, `importing: "profile",`],
  ["ui/lib/onboarding.js", `importing: {\n    loaded:`, `importing: {\n    toggleSite: (s, e) => ({ ...s, excluded: toggled(s.excluded, e.domain) }),\n    loaded:`],
  ["ui/lib/onboarding.js", `: state.excluded.size > 0\n`, `: true\n`],
  ["ui/lib/onboarding.js", `return ["setup", "--agents", agents.join(","), "--cli", "--json"];`, `return ["setup", ...(agents.length ? ["--agents", agents.join(",")] : []), "--cli", "--json"];`],
  ["ui/lib/onboarding.js", `typeof n === "number" ? String(n) : "—"`, `String(n ?? 0)`],
  ["ui/lib/onboarding.js", `typeof n === "number" ? String(n) : "—"`, `n ? String(n) : "—"`],
  ["ui/lib/onboarding.js", `conflict: r.result === "conflict"`, `conflict: false`],
  ["ui/lib/onboarding.js", `if (setup?.cli) rows.push`, `if (false) rows.push`],
  ["ui/lib/onboarding.js", `new Set(filter.domains ?? [])`, `new Set(filter.only ?? [])`],
  ["ui/lib/onboarding.js", `use: state.mode === "except" ? !state.excluded.has(site.domain) : state.included.has(site.domain)`, `use: !state.excluded.has(site.domain)`],
  ["ui/lib/onboarding.js", `share: site.visits / most`, `share: site.visits / 1000`],
  ["ui/lib/window-view.js", `const LIVE = new Set(["running", "waiting"]);`, `const LIVE = new Set(["running", "waiting", "idle"]);`],
  ["ui/lib/window-view.js", `return visible && LIVE.has(state)`, `return LIVE.has(state)`],
  ["ui/lib/window-view.js", `preview: POLL_MS.preview, actions: POLL_MS.actions`, `preview: POLL_MS.actions, actions: POLL_MS.preview`],
  ["ui/lib/window-view.js", `Math.max(0, Math.floor((now - start) / 1000))`, `Math.floor((now - start) / 1000)`],
  ["ui/lib/window-view.js", `return h > 0 ? \`\${h}:\${String(m).padStart(2, "0")}:\${s}\` : \`\${m}:\${s}\`;`, `return \`\${h * 60 + m}:\${s}\`;`],
  ["ui/lib/window-view.js", `time: LIVE.has(s.state) ? elapsed(s.startedAt, now) : null`, `time: elapsed(s.startedAt, now)`],
  ["ui/lib/window-view.js", `return view.groups.flatMap((g) => g.spaces).map(`, `return view.spaces.map(`],
  ["ui/lib/window-view.js", `if (spaces.some((s) => s.id === selectedId)) return selectedId;`, ``],
  ["ui/lib/window-view.js", `const time = space.state === "running" || space.state === "waiting" ? elapsed(space.startedAt, now) : null;`, `const time = elapsed(space.startedAt, now);`],
  ["ui/lib/window-view.js", `canShow: tools.has("show") && space.pages.length > 0`, `canShow: tools.has("show")`],
  ["ui/lib/window-view.js", `helpReason: space.state === "waiting" ? space.helpReason : null`, `helpReason: space.helpReason`],
  ["ui/lib/window-view.js", `const plural = (n, one, many = \`\${one}s\`) => \`\${n} \${n === 1 ? one : many}\`;`, `const plural = (n, one, many = \`\${one}s\`) => \`\${n} \${many}\`;`],
  ["ui/lib/window-view.js", `if (live && rows.length > 0) rows[rows.length - 1].fresh = true;`, `if (rows.length > 0) rows[rows.length - 1].fresh = true;`],
  ["ui/lib/window-view.js", `if (live && rows.length > 0) rows[rows.length - 1].fresh = true;`, `if (live && rows.length > 0) rows[0].fresh = true;`],
  ["ui/lib/window-view.js", `if (line.outcome !== "ok") out.push`, `if (false) out.push`],
  ["ui/lib/window-view.js", `return a.host === b.host && path ? path : \`\${b.host}\${path}\`;`, `return path || b.host;`],
  ["ui/lib/window-view.js", `if (n > 0) out.push`, `if (n !== 0) out.push`],
  ["ui/lib/window-view.js", `if (n < 0) out.push`, `if (false) out.push`],
  ["ui/lib/window-view.js", `for (const label of r.popups ?? [])`, `for (const label of [])`],
  ["ui/lib/window-view.js", `ok: line.outcome === "ok"`, `ok: true`],
  ["ui/lib/window-view.js", `text: line.label || targetText(line.target)`, `text: targetText(line.target)`],
  ["ui/lib/window-view.js", `text: line.label || targetText(line.target)`, `text: line.label`],
  ["ui/lib/window-view.js", `const QUIET = new Set(["wait", "evaluate", "cdp", "snapshot", "innerText", "screenshot", "fetch"]);`, `const QUIET = new Set(["wait", "evaluate", "cdp", "snapshot", "innerText", "screenshot", "fetch", "click"]);`],
  ["ui/lib/window-view.js", `const folds = (r) => r.quiet && r.ok && r.chips.length === 0;`, `const folds = (r) => r.quiet;`],
  ["ui/lib/window-view.js", `&& prev.verb === row.verb)`, `&& true)`],
  ["ui/lib/window-view.js", `rows[rows.length - 1] = { ...row, key: prev.key, count: prev.count + 1 };`, `rows[rows.length - 1] = { ...prev, count: prev.count + 1 };`],
  ["ui/lib/window-view.js", `if (!lines.slice(i).some((l) => l.receipt?.url)) return true;`, `if (!lines.slice(i + 1).some((l) => l.receipt?.url)) return true;`],
  ["ui/lib/window-view.js", `if (!lines.slice(i).some((l) => l.receipt?.url)) return true;`, `return true;`],
  ["ui/lib/window-view.js", `const at = lines[i].receipt?.url?.from ?? urlBefore(lines, i);`, `const at = urlBefore(lines, i);`],
  ["ui/lib/window-view.js", `const lines = actions.filter((l) => l.page === preview.label);`, `const lines = actions;`],
  ["ui/lib/window-view.js", `if (i < 0) return false;`, `if (i < 0) return true;`],
  ["ui/lib/window-view.js", `return \`\${u.origin}\${u.pathname}\`;`, `return url;`],
  ["ui/lib/window-view.js", `return label ? \`\${agent} · \${label}\` : agent;`, `return \`\${agent} · \${label}\`;`],
  ["ui/lib/window-view.js", `(box.width - preview.width * scale) / 2 + c.x * scale`, `c.x * scale`],
  ["ui/lib/window-view.js", `(box.height - preview.height * scale) / 2 + c.y * scale`, `c.y * scale`],
  ["ui/lib/window-view.js", `Math.min(box.width / preview.width, box.height / preview.height)`, `box.width / preview.width`],
  ["ui/lib/window-view.js", `flipX: x + TAG_GAP.x + tag.width > box.width`, `flipX: x + tag.width > box.width`],
  ["ui/lib/window-view.js", `flipY: y + TAG_GAP.y + tag.height > box.height`, `flipY: false`],
  ["ui/lib/window-view.js", `if (c.x < 0 || c.y < 0 || c.x > preview.width || c.y > preview.height) return null;`, ``],
  ["ui/lib/window-view.js", `const domains = (f.kind === "only" ? f.domains : f.except) ?? [];`, `const domains = f.except ?? [];`],
  ["ui/lib/window-view.js", `[...domains].sort()`, `[...domains]`],
  ["ui/lib/window-view.js", `tone: a.installed ? "ok" : a.detected ? "todo" : "absent"`, `tone: a.installed ? "ok" : "todo"`],
  ["ui/lib/window-view.js", `return new URL(target).host;`, `return target;`],
  ["ui/lib/update-view.js", `Math.min(100, Math.max(0, Math.floor((received * 100) / total)))`, `Math.floor((received * 100) / total)`],
  ["ui/lib/update-view.js", `total <= 0 ||`, ``],
  ["ui/lib/update-view.js", `s.retry === "update" ? { tone: "danger"`, `true ? { tone: "danger"`],
  ["ui/lib/update-view.js", `action: { ...UPDATE, disabled: true } };\n    case "installing"`, `action: UPDATE };\n    case "installing"`],
  ["ui/lib/update-view.js", `text: \`Baton is up to date (\${s.current}).\``, `text: "Baton is up to date."`],
];

let survived = 0;
for (const [file, from, to] of MUTANTS) {
  const original = readFileSync(file, "utf8");
  if (!original.includes(from)) throw new Error(`mutant source not found in ${file}: ${from}`);
  writeFileSync(file, original.replace(from, to));
  let caught = false;
  try {
    execFileSync(process.execPath, ["--test", "test/"], { stdio: "ignore" });
  } catch {
    caught = true;
  } finally {
    writeFileSync(file, original);
  }
  if (!caught) survived++;
  console.log(`${caught ? "caught  " : "SURVIVED"} ${file}: ${to || "(deleted) " + from}`);
}
console.log(`${MUTANTS.length - survived}/${MUTANTS.length} mutants caught`);
process.exitCode = survived > 0 ? 1 : 0;

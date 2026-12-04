// @ts-check
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { tempDir } from "./tmp.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = ".claude/skills/verify/SKILL.md";
const HELPER = path.join(ROOT, ".claude/skills/verify/baton.sh");
const read = (/** @type {string} */ p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const BASH = process.platform === "win32" && "the verify skill drives this checkout with bash on the owner's Mac";
const lines = read(SKILL).split("\n");

/** @param {string} dir */
const sources = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((f) => path.join(dir, f))
    .filter((f) => fs.statSync(path.join(ROOT, f)).isFile() && !f.startsWith("test/fixtures") && f !== "test/verify-skill.test.js")
    .map(read)
    .join("\n");

const codeSpansByLine = (() => {
  let fenced = false;
  return lines.map((line, i) => {
    if (line.startsWith("```")) {
      fenced = !fenced;
      return { n: i + 1, spans: [], fenced: false };
    }
    return { n: i + 1, spans: fenced ? [line] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]), fenced };
  });
})();

/** @param {number} n @param {string} name @param {string} why */
const stale = (n, name, why) => `${SKILL}:${n} names \`${name}\`, which ${why}. Fix that line of the skill, or restore \`${name}\`.`;

/** @param {(span: string, n: number, fenced: boolean) => string[]} check */
function problems(check) {
  return codeSpansByLine.flatMap(({ n, spans, fenced }) => spans.flatMap((s) => check(s, n, fenced)));
}

test("every repo path the skill names exists", () => {
  const found = problems((span, n) =>
    [...span.matchAll(/(?<![\w$/{}.:-])(\.?[\w-]+(?:\/[\w.*-]+)+)/g)]
      .map((m) => m[1])
      .filter((p) => !p.startsWith(".twin-scratch"))
      .filter((p) => {
        if (!p.includes("*")) return !fs.existsSync(path.join(ROOT, p));
        const dir = path.dirname(p);
        const re = new RegExp(`^${path.basename(p).replace(/\./g, "\\.").replace(/\*/g, ".*")}$`);
        return !fs.existsSync(path.join(ROOT, dir)) || !fs.readdirSync(path.join(ROOT, dir)).some((f) => re.test(f));
      })
      .map((p) => stale(n, p, "does not exist in the repo")),
  );
  const absolute = BASH ? [] : problems((span, n) => (span.startsWith("/") && !fs.existsSync(span) ? [stale(n, span, "is not on this Mac")] : []));
  assert.deepEqual([...found, ...absolute], []);
});

test("every env var the skill names is read by the helper, bin, src or test/e2e", () => {
  const readers = [read(".claude/skills/verify/baton.sh"), sources("bin"), sources("src"), sources("test/e2e")].join("\n");
  const found = problems((span, n, fenced) =>
    (fenced ? [] : [...span.matchAll(/^\$?([A-Z][A-Z0-9]*_[A-Z0-9_]+)(?:=|$)/g)])
      .map((m) => m[1])
      .filter((name) => !new RegExp(`process\\.env\\.${name}\\b|env\\(["']${name}["']\\)|\\$\\{${name}\\b`).test(readers))
      .map((name) => stale(n, name, "nothing reads any more")),
  );
  assert.deepEqual(found, []);
});

test("every command the skill runs exists", () => {
  const helperSource = read(".claude/skills/verify/baton.sh");
  const own = new Set([...helperSource.matchAll(/^ {2}([\w|-]+)\)$/gm)].flatMap((m) => m[1].split("|")));
  const batonHelp = spawnSync(process.execPath, [path.join(ROOT, "bin/baton.js"), "help"], { encoding: "utf8" }).stdout;
  const scripts = JSON.parse(read("package.json")).scripts;
  const found = problems((span, n) => [
    ...[...span.matchAll(/baton\.sh (?:(e2e) ([\w-]+)|([\w-]+))/g)].flatMap(([, e2e, script, cmd]) => {
      if (e2e) return fs.existsSync(path.join(ROOT, `test/e2e/${script}.js`)) ? [] : [stale(n, `e2e ${script}`, `has no test/e2e/${script}.js`)];
      if (own.has(cmd)) return [];
      return new RegExp(`\\b${cmd}\\b`).test(batonHelp) ? [] : [stale(n, `baton.sh ${cmd}`, "is neither a baton.sh command nor in `baton help`")];
    }),
    ...[...span.matchAll(/^npm (?:run )?([\w-]+)/g)].flatMap(([, s]) => (scripts[s] ? [] : [stale(n, `npm ${s}`, "is not a package.json script")])),
  ]);
  assert.deepEqual(found, []);
});

test("every Baton API method and source name the skill uses is still there", () => {
  const api = read("skill/SKILL.md");
  const src = sources("src");
  const found = problems((span, n, fenced) => [
    ...(fenced ? [...span.matchAll(/(?:\b(?:task|page)\.|\bawait )(\w+)\(/g)] : [])
      .map((m) => m[1])
      .filter((name) => !api.includes(`${name}(`))
      .map((name) => stale(n, `${name}()`, "skill/SKILL.md no longer documents")),
    ...(fenced ? [] : [...span.matchAll(/^([a-z]+[A-Z]\w*)(?:\(\))?$/g)])
      .map((m) => m[1])
      .filter((name) => !src.includes(name))
      .map((name) => stale(n, name, "src no longer defines")),
  ]);
  assert.deepEqual(found, []);
});

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const address = s.address();
      s.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

/** @param {Record<string, string | undefined>} env @param {string[]} args */
const helper = (env, ...args) => {
  const { TWIN_PORT, BATON_HOME, BATON_PORT, ...rest } = process.env;
  return spawnSync(HELPER, args, { env: { ...rest, ...env }, encoding: "utf8" });
};

test("baton.sh refuses a missing, malformed or owner's TWIN_PORT", { skip: BASH }, () => {
  for (const port of [undefined, "", "abc", "0", "-1", "007", "4103.5", "65536", "9333"]) {
    const r = helper({ TWIN_PORT: port, VERIFY_SCRATCH: tempDir("verify-") }, "status");
    assert.equal(r.status, 2, `TWIN_PORT=${port}`);
    assert.match(r.stderr, /set TWIN_PORT to a free port other than 9333/);
  }
});

test("baton.sh e2e and notified refuse names and windows they cannot use", { skip: BASH }, async () => {
  const env = { TWIN_PORT: String(await freePort()), VERIFY_SCRATCH: tempDir("verify-") };
  for (const name of [[], [""], ["nosuch"], ["../help"], ["harness"], ["act.js"]]) {
    const r = helper(env, "e2e", ...name);
    assert.equal(r.status, 2, `e2e ${name}`);
    assert.match(r.stderr, /usage: baton\.sh e2e <name>, one of: .*\bact\b/);
  }
  for (const window of ["abc", "0m", "-1m", "1.5m", "2d"]) {
    const r = helper(env, "notified", window);
    assert.equal(r.status, 2, `notified ${window}`);
    assert.match(r.stderr, /usage: baton\.sh notified/);
  }
});

test("baton.sh runs this checkout on the scratch home and port, and clean leaves nothing", { skip: BASH }, async () => {
  const scratch = tempDir("verify-");
  const port = String(await freePort());
  const env = { TWIN_PORT: port, VERIFY_SCRATCH: scratch, BATON_HOME: "/must/not/be/used", BATON_PORT: "9333" };

  assert.equal(helper(env, "--version").stdout.trim(), JSON.parse(read("package.json")).version);
  const status = helper(env, "status", "--json");
  assert.equal(status.status, 0, status.stderr);
  const { home, browser } = JSON.parse(status.stdout);
  assert.deepEqual([home, browser.state, browser.port], [path.join(scratch, "home"), "stopped", Number(port)]);

  fs.mkdirSync(path.join(scratch, "home"), { recursive: true });
  const clean = helper(env, "clean");
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, new RegExp(`port ${port} free`));
  assert.equal(fs.existsSync(scratch), false);
});

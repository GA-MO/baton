import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDeps, parseOptions, publish } from "../../publish/publish-public.js";
import { newer } from "../../src/self-update.js";
import { newSecret, parseSecret, publicKeyText } from "../../publish/updater-key.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPO = "GA-MO/baton";
const OLD = "0.3.2";
const [served = path.join(ROOT, "release"), origin = "http://127.0.0.1:8765"] = process.argv.slice(2);
const NEW = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
if (!newer(NEW, OLD)) throw new Error(`package.json says ${NEW}, which is not newer than ${OLD}, so there is no update to test.`);

const author = { GIT_AUTHOR_NAME: "Baton CI", GIT_AUTHOR_EMAIL: "ci@example.com", GIT_COMMITTER_NAME: "Baton CI", GIT_COMMITTER_EMAIL: "ci@example.com" };
/** @param {string[]} args @param {string} [cwd] */
function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...author } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baton-release-")));
const secret = newSecret();
const pubkey = publicKeyText(parseSecret(secret));

const publicGit = path.join(work, "public.git");
git(["init", "-q", "--bare", "-b", "main", publicGit]);
const seed = path.join(work, "seed");
fs.mkdirSync(seed);
fs.writeFileSync(path.join(seed, "README.md"), "# Baton\n");
git(["init", "-q", "-b", "main"], seed);
git(["add", "."], seed);
git(["commit", "-q", "-m", `Baton ${OLD}`], seed);
git(["push", "-q", publicGit, "main"], seed);

const tracked = git(["ls-files", "-z"], ROOT).split("\0").filter(Boolean);

/** @param {string} version */
function release(version) {
  const repo = path.join(work, `private-${version}`);
  for (const file of tracked) fs.cpSync(path.join(ROOT, file), path.join(repo, file), { verbatimSymlinks: true });
  fs.writeFileSync(path.join(repo, "updater.pub"), `${pubkey}\n`);
  for (const name of ["package.json", "package-lock.json"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, name), "utf8"));
    manifest.version = version;
    if (manifest.packages?.[""]) manifest.packages[""].version = version;
    fs.writeFileSync(path.join(repo, name), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const bare = path.join(work, `origin-${version}.git`);
  git(["init", "-q", "--bare", "-b", "main", bare]);
  git(["init", "-q", "-b", "main"], repo);
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", version], repo);
  git(["remote", "add", "origin", bare], repo);
  git(["push", "-q", "-u", "origin", "main"], repo);
  const folder = path.join(work, `publish-${version}`);
  console.log(`▸ node publish/publish-public.js (dry run) at ${version}`);
  publish(parseOptions(["--repo", REPO, "--remote", publicGit, "--work", folder, "--images-checked"]), { ...defaultDeps(), repoRoot: repo, web: origin, env: { BATON_UPDATER_KEY: secret } });
  return folder;
}

const built = { [OLD]: release(OLD), [NEW]: release(NEW) };
const at = (/** @type {string[]} */ ...parts) => path.join(served, ...parts);
fs.rmSync(served, { recursive: true, force: true });
for (const [version, folder] of Object.entries(built)) fs.cpSync(path.join(folder, "out"), at(REPO, "releases", "download", `v${version}`), { recursive: true });
fs.cpSync(path.join(built[NEW], "out"), at(REPO, "releases", "latest", "download"), { recursive: true });

const shipped = fs.readFileSync(path.join(ROOT, "updater.pub"), "utf8").trim();
const installer = fs.readFileSync(path.join(built[NEW], "tree", "install.ps1"), "utf8");
if (!installer.includes(`$UpdaterPub = '${shipped}'`)) throw new Error("The published install.ps1 does not trust the key in updater.pub.");
fs.mkdirSync(at("raw", REPO, "main"), { recursive: true });
fs.writeFileSync(at("raw", REPO, "main", "install.ps1"), installer.replace(`$UpdaterPub = '${shipped}'`, `$UpdaterPub = '${pubkey}'`));

const latest = JSON.parse(fs.readFileSync(at(REPO, "releases", "latest", "download", "latest.json"), "utf8"));
const oldSignature = fs.readFileSync(at(REPO, "releases", "download", `v${OLD}`, "baton-cli.tar.gz.sig"), "utf8");
fs.mkdirSync(at("tampered"));
fs.writeFileSync(at("tampered", "latest.json"), `${JSON.stringify({ ...latest, cli: { ...latest.cli, signature: oldSignature } }, null, 2)}\n`);

fs.writeFileSync(at("release.json"), `${JSON.stringify({ origin, repo: REPO, old: OLD, new: NEW }, null, 2)}\n`);
fs.rmSync(work, { recursive: true, force: true });
console.log(`✓ Releases ${OLD} and ${NEW} in ${served}, served from ${origin}`);

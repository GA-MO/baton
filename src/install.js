// @ts-check
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BatonError } from "./errors.js";
import { platform } from "./platform/index.js";
import { isAlive } from "./store.js";

export const ROOT = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));

/** @type {string} */
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

export const NODE_DIST = "https://nodejs.org/dist";

/** @typedef {{ kind: "cli", dir: string, current: string } | { kind: "checkout", root: string }} Install */

/** @param {string} [realRoot] @returns {Install} */
export function locate(realRoot = ROOT) {
  const dir = path.dirname(path.dirname(realRoot));
  const current = path.join(dir, "current");
  if (path.basename(path.dirname(realRoot)) === "versions" && realpathOrNull(current) === realRoot) return { kind: "cli", dir, current };
  return { kind: "checkout", root: realRoot };
}

/** @param {string} file */
export function realpathOrNull(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

export function linkRoot(install = locate()) {
  return install.kind === "cli" ? install.current : ROOT;
}

export function nodeFor(install = locate()) {
  return install.kind === "cli" ? path.join(install.current, ...platform.runtime.through) : process.execPath;
}

/**
 * Windows refuses a rename onto a directory, a junction included, so there the old link goes first.
 * @param {string} tmp @param {string} file
 */
export function replaceLink(tmp, file) {
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if ((code !== "EPERM" && code !== "EEXIST") || !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw e;
    fs.unlinkSync(file);
    fs.renameSync(tmp, file);
  }
}

/** @param {string} message */
const fail = (message) => new BatonError("error", message);

const SEMVER = /^\d+\.\d+\.\d+$/;

/** @typedef {{ version: string, sha256: string }} NodeRuntime */

/** @param {string} pkg */
function manifestAt(pkg) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** @param {string} pkg @param {string} version @returns {NodeRuntime} */
function checkedManifest(pkg, version) {
  const manifest = manifestAt(pkg);
  if (!manifest) throw fail("baton-cli.tar.gz has no baton/package.json. Nothing was installed.");
  if (manifest.version !== version) throw fail(`baton-cli.tar.gz holds baton ${manifest.version}, not ${version}. Nothing was installed.`);
  const runtime = manifest.nodeRuntime;
  const sha256 = runtime?.[platform.runtime.pin];
  if (typeof runtime?.version !== "string" || !SEMVER.test(runtime.version) || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw fail(`baton ${version} does not name the Node.js it runs on. Nothing was installed.`);
  }
  return { version: runtime.version, sha256 };
}

/** @param {string} version */
export const nodeArchiveName = (version) => platform.runtime.archive(version);

/** @typedef {{ kind: "download", dist: string } | { kind: "local", archive: string, shasums: string }} NodeSource */

/** @param {string} url */
async function fetchBytes(url) {
  let res;
  try {
    res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(5 * 60_000) });
  } catch {
    throw fail(`baton couldn't download ${url}. Check your internet connection, then try again. Nothing was installed.`);
  }
  if (!res.ok) throw fail(`${url} answered HTTP ${res.status}. Try again later. Nothing was installed.`);
  return Buffer.from(await res.arrayBuffer());
}

/** @param {NodeRuntime} runtime @param {NodeSource} source */
async function nodeArchive(runtime, source) {
  const name = nodeArchiveName(runtime.version);
  if (source.kind === "local") return { bytes: fs.readFileSync(source.archive), shasums: fs.readFileSync(source.shasums, "utf8") };
  const base = `${source.dist}/v${runtime.version}`;
  const [bytes, shasums] = await Promise.all([fetchBytes(`${base}/${name}`), fetchBytes(`${base}/SHASUMS256.txt`)]);
  return { bytes, shasums: shasums.toString("utf8") };
}

/** @param {string} dir @param {NodeRuntime} runtime @param {NodeSource} source */
async function ensureNode(dir, runtime, source) {
  const target = path.join(dir, "node", runtime.version);
  const binary = (/** @type {string} */ root) => path.join(root, ...platform.runtime.binary);
  if (isExecutable(binary(target))) return;
  const name = nodeArchiveName(runtime.version);
  const { bytes, shasums } = await nodeArchive(runtime, source);
  const actual = createHash("sha256").update(bytes).digest("hex");
  const listed = shasums.split("\n").find((l) => l.trim().endsWith(`  ${name}`))?.split(/\s+/)[0];
  if (actual !== runtime.sha256 || actual !== listed) {
    throw fail(`The Node.js ${runtime.version} download does not match its SHA-256 (baton pins ${runtime.sha256}, nodejs.org lists ${listed ?? "nothing"}, the file is ${actual}). Nothing was installed.`);
  }
  const staging = freshStaging(path.join(dir, "node"), runtime.version);
  try {
    const top = name.replace(/\.(tar\.gz|zip)$/, "");
    const archive = path.join(staging, name);
    fs.writeFileSync(archive, bytes);
    const tar = spawnSync(platform.tar, ["-xf", archive, "-C", staging, "--strip-components", "1", ...platform.runtime.members.map((m) => `${top}/${m}`)], { encoding: "utf8" });
    fs.rmSync(archive, { force: true });
    if (tar.status !== 0 || !isExecutable(binary(staging))) throw fail(`${name} would not unpack: ${(tar.stderr || tar.error?.message || "").trim()}. Nothing was installed.`);
    renameOrAdopt(staging, target, () => isExecutable(binary(target)));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** An empty folder in `parent` for this process to unpack `version` into before renaming it into place. @param {string} parent @param {string} version */
function freshStaging(parent, version) {
  const staging = path.join(parent, `.${version}-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  return staging;
}

/** A freshStaging folder whose process still runs; prune removes one an interrupted install left. @param {string} name */
function isLiveStaging(name) {
  const pid = /^\.[\d.]+-(\d+)$/.exec(name)?.[1];
  return pid !== undefined && isAlive(Number(pid));
}

/** @param {string} file */
function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} from @param {string} to @param {() => boolean} complete */
function renameOrAdopt(from, to, complete) {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw e;
    if (!complete()) {
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(from, to);
    }
  }
}

/** @param {string} realDir @param {Buffer} archive @param {string} version @param {NodeSource} source @returns {Promise<"installed" | "unchanged">} */
export async function installArchive(realDir, archive, version, source) {
  fs.mkdirSync(realDir, { recursive: true });
  const dir = fs.realpathSync(realDir);
  const versions = path.join(dir, "versions");
  const target = path.join(versions, version);
  const staging = freshStaging(versions, version);
  try {
    const tar = spawnSync(platform.tar, ["-xzf", "-", "-C", staging], { input: archive, encoding: "utf8" });
    if (tar.status !== 0) throw fail(`baton-cli.tar.gz would not unpack: ${(tar.stderr || tar.error?.message || "").trim()}. Nothing was installed.`);
    const pkg = path.join(staging, "baton");
    const runtime = checkedManifest(pkg, version);
    await ensureNode(dir, runtime, source);
    platform.runtime.link(pkg, dir, runtime.version);
    const previous = realpathOrNull(path.join(dir, "current"));
    const result = previous === target ? "unchanged" : "installed";
    if (result === "installed") {
      renameOrAdopt(pkg, target, () => manifestAt(target)?.version === version && isExecutable(path.join(target, ...platform.runtime.through)));
      const link = path.join(dir, `current.${process.pid}.tmp`);
      fs.rmSync(link, { force: true });
      fs.symlinkSync(path.join("versions", version), link, "junction");
      replaceLink(link, path.join(dir, "current"));
    }
    prune(dir, [target, previous, ROOT, ...runningRoots(dir)]);
    return result;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

const RUNNING = "running";

/** @param {string} dir */
export function markRunning(dir) {
  const file = path.join(dir, RUNNING, String(process.pid));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ROOT);
  } catch {
    return;
  }
  process.on("exit", () => fs.rmSync(file, { force: true }));
}

/** @param {string} dir */
function runningRoots(dir) {
  const running = path.join(dir, RUNNING);
  let names;
  try {
    names = fs.readdirSync(running);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = path.join(running, name);
    if (/^\d+$/.test(name) && isAlive(Number(name))) {
      try {
        return [fs.readFileSync(file, "utf8")];
      } catch {
        return [];
      }
    }
    fs.rmSync(file, { force: true });
    return [];
  });
}

/** @param {string} dir @param {(string | null)[]} keep */
function prune(dir, keep) {
  const versions = path.join(dir, "versions");
  const used = new Set();
  for (const name of fs.readdirSync(versions)) {
    if (isLiveStaging(name)) continue;
    const file = path.join(versions, name);
    if (!keep.includes(file)) fs.rmSync(file, { recursive: true, force: true });
    else used.add(realpathOrNull(path.join(file, ...platform.runtime.through)));
  }
  const nodes = path.join(dir, "node");
  for (const name of fs.readdirSync(nodes)) {
    if (isLiveStaging(name)) continue;
    const file = path.join(nodes, name);
    if (!used.has(path.join(file, ...platform.runtime.binary))) fs.rmSync(file, { recursive: true, force: true });
  }
}

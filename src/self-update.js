// @ts-check
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BatonError } from "./errors.js";
import { NODE_DIST, ROOT, VERSION, installArchive, locate } from "./install.js";
import { KeyError, parsePublicKey, signedFor, verifyUpdate } from "./signature.js";

const LATEST_URL = "https://github.com/GA-MO/baton/releases/latest/download/latest.json";
export const CLI_FILE = "baton-cli.tar.gz";
export const PUBKEY_FILE = "updater.pub";
const SETTINGS = "updates.json";
const CHECKED = "update-check.json";
const EVERY_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
export const INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash";
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** @param {string} message */
const fail = (message) => new BatonError("error", message);

/** @param {string} a @param {string} b */
export function newer(a, b) {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]);
  return false;
}

/** @param {NodeJS.ProcessEnv} env */
export function latestUrl(env = process.env) {
  const url = env.BATON_UPDATE_URL || LATEST_URL;
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) throw new BatonError("usage", `BATON_UPDATE_URL must be an http or https URL, got "${url}"`);
  return url;
}

/** @param {string} dir */
function automaticChecks(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, SETTINGS), "utf8");
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT";
  }
  try {
    const automatic = JSON.parse(text)?.automatic;
    return typeof automatic === "boolean" && automatic;
  } catch {
    return false;
  }
}

/** @param {string} file @param {unknown} value */
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  fs.renameSync(tmp, file);
}

/** @param {string} dir @param {boolean} on */
export function setAutomaticChecks(dir, on) {
  writeJson(path.join(dir, SETTINGS), { automatic: on });
}

/** @param {string} dir @returns {{ at: number | null, latestCli: string | null }} */
function readChecked(dir) {
  try {
    const { checkedAt, latestCli } = JSON.parse(fs.readFileSync(path.join(dir, CHECKED), "utf8"));
    const at = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
    return { at: Number.isNaN(at) ? null : at, latestCli: typeof latestCli === "string" && SEMVER.test(latestCli) ? latestCli : null };
  } catch {
    return { at: null, latestCli: null };
  }
}

/** @param {string} dir @param {number} at @param {string | null} latestCli */
export function writeChecked(dir, at, latestCli) {
  writeJson(path.join(dir, CHECKED), { checkedAt: new Date(at).toISOString(), latestCli });
}

/**
 * @typedef {{ version: string, cli: { url: string, signature: string } | null }} Release
 * @param {unknown} json @returns {Release}
 */
export function parseRelease(json) {
  const unreadable = fail("GitHub sent update information baton cannot read. Try again later.");
  if (typeof json !== "object" || json === null) throw unreadable;
  const { version, cli } = /** @type {Record<string, unknown>} */ (json);
  if (typeof version !== "string" || !SEMVER.test(version)) throw unreadable;
  if (cli === undefined) return { version, cli: null };
  if (typeof cli !== "object" || cli === null) throw unreadable;
  const { url, signature } = /** @type {Record<string, unknown>} */ (cli);
  if (typeof url !== "string" || !/^https?:\/\//.test(url) || !URL.canParse(url) || typeof signature !== "string" || signature === "") throw unreadable;
  return { version, cli: { url, signature } };
}

/** @param {string} url @param {number} timeoutMs */
async function get(url, timeoutMs) {
  return fetch(url, { headers: { "user-agent": `baton/${VERSION}` }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
}

/** @param {string} dir @param {string} url */
export async function checkLatest(dir, url) {
  const at = Date.now();
  writeChecked(dir, at, readChecked(dir).latestCli);
  let res;
  try {
    res = await get(url, CHECK_TIMEOUT_MS);
  } catch {
    throw fail("baton couldn't reach GitHub. Check your internet connection, then run baton update again.");
  }
  if (!res.ok) throw fail(`GitHub didn't send Baton's update information (HTTP ${res.status}). Try again later.`);
  let json;
  try {
    json = await res.json();
  } catch {
    throw fail("GitHub sent update information baton cannot read. Try again later.");
  }
  const release = parseRelease(json);
  if (release.cli) writeChecked(dir, at, release.version);
  return release;
}

/** @param {string} url */
async function download(url) {
  let res;
  try {
    res = await get(url, DOWNLOAD_TIMEOUT_MS);
  } catch {
    throw fail("baton couldn't reach GitHub to download the update. Check your internet connection, then run baton update again.");
  }
  if (!res.ok) throw fail(`GitHub didn't send the update file (HTTP ${res.status}). Try again later.`);
  try {
    return Buffer.from(await res.arrayBuffer());
  } catch {
    throw fail("The download from GitHub stopped. Check your internet connection, then run baton update again.");
  }
}

/** @param {Buffer} bytes @param {string} signature @param {string} version @param {string} pubkey */
function assertSignedCliRelease(bytes, signature, version, pubkey) {
  const refused = (/** @type {string} */ why) => fail(`The download isn't signed with Baton's release key, so it may be damaged or not from Baton (${why}). Nothing was installed.`);
  let trusted;
  try {
    trusted = verifyUpdate(bytes, signature, parsePublicKey(pubkey.trim()));
  } catch (e) {
    if (e instanceof KeyError) throw refused(e.message.replace(/\.$/, ""));
    throw e;
  }
  const signed = signedFor(trusted);
  if (signed.file !== CLI_FILE || signed.version !== version) throw refused(`it is signed as ${signed.file ?? "no file"} ${signed.version ?? "with no version"}, not ${CLI_FILE} ${version}`);
}



/**
 * @typedef {{ state: "updated", from: string, to: string } | { state: "current", version: string }} UpdateResult
 * @param {{ install?: import("./install.js").Install, url?: string, nodeDist?: string }} [opts]
 * @returns {Promise<UpdateResult>}
 */
export async function update({ install = locate(), url = latestUrl(), nodeDist = process.env.BATON_NODE_DIST || NODE_DIST } = {}) {
  if (install.kind !== "cli") throw fail(`This baton runs from a source checkout (${install.root}); update it with git pull. baton update updates the baton that install.sh installed.`);
  let pubkey;
  try {
    pubkey = fs.readFileSync(path.join(ROOT, PUBKEY_FILE), "utf8");
  } catch {
    throw fail(`This baton has no ${PUBKEY_FILE}, so it cannot check a download. Run the install command again: ${INSTALL_COMMAND}`);
  }
  const release = await checkLatest(install.dir, url);
  if (!newer(release.version, VERSION)) return { state: "current", version: VERSION };
  if (!release.cli) throw fail(`Baton ${release.version} on GitHub has no command-line download yet. Try again later.`);
  const archive = await download(release.cli.url);
  assertSignedCliRelease(archive, release.cli.signature, release.version, pubkey);
  try {
    await installArchive(install.dir, archive, release.version, { kind: "download", dist: nodeDist });
  } catch (e) {
    if (e instanceof BatonError) throw e;
    throw fail(`Installing Baton ${release.version} in ${install.dir} failed: ${e instanceof Error ? e.message : e}. The installed version is unchanged.`);
  }
  return { state: "updated", from: VERSION, to: release.version };
}

/** @param {string} dir */
export function noticeNewerVersion(dir) {
  const { latestCli } = readChecked(dir);
  if (latestCli && newer(latestCli, VERSION)) process.stderr.write(`baton: Baton ${latestCli} is available (this is ${VERSION}). Run baton update to install it.\n`);
}

/** @param {string} dir */
export function checkInBackgroundWhenDue(dir) {
  if (!automaticChecks(dir)) return;
  const { at, latestCli } = readChecked(dir);
  const now = Date.now();
  if (at !== null && now - at < EVERY_MS && now >= at) return;
  try {
    writeChecked(dir, now, latestCli);
  } catch {
    return;
  }
  spawn(process.execPath, [fileURLToPath(new URL("./update-check.js", import.meta.url)), dir], { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
}

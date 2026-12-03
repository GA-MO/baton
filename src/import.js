// @ts-check
// Human-run import: copy site data from a Chrome profile into the agent profile, keeping only the sites
// the SiteFilter allows. Each importable item is one entry in ITEMS. Cookie values stay encrypted.
// Nothing reads the Keychain, Login Data, Web Data, or Local/Session Storage.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BatonError } from "./errors.js";
import { isProfileInUse } from "./browser.js";
import { BOOKMARKS_SNAPSHOT, HISTORY_SNAPSHOT, IMPORT_RECORD, UNDECRYPTABLE_COOKIE, loadSqlite, writeHistorySnapshot } from "./imported.js";
import { ensureDirs } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** A domain the user named, normalized to [a-z0-9.-]. @typedef {string & { __brand: "Domain" }} Domain */

export class ImportError extends BatonError {
  /** @param {string} message */
  constructor(message) {
    super("import-refused", message);
  }
}

export const DEFAULT_CHROME_DIR = path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");

export const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** @param {string} csv @returns {Domain[]} */
export function parseDomains(csv) {
  const domains = csv.split(",").map((d) => d.trim().toLowerCase().replace(/^\.+/, "")).filter(Boolean);
  if (domains.length === 0) throw new ImportError("name at least one domain, e.g. --only trello.com,atlassian.com");
  for (const d of domains) {
    if (!DOMAIN.test(d))
      throw new ImportError(`"${d}" is not a domain; use plain names like trello.com (no wildcards, schemes, paths or ports)`);
  }
  return /** @type {Domain[]} */ ([...new Set(domains)]);
}

/**
 * Which sites an import keeps. `only` keeps the listed domains; `all` keeps everything except the listed ones.
 * @typedef {{ kind: "only", domains: readonly Domain[] } | { kind: "all", except: readonly Domain[] }} SiteFilter
 */

/** True when `host` is d or a subdomain of d. A leading dot (cookie host_key) and a trailing dot (FQDN) are ignored. @param {string} host @param {string} d */
export function hostCovered(host, d) {
  const h = host.toLowerCase().replace(/^\.+/, "").replace(/\.$/, "");
  return h === d || h.endsWith(`.${d}`);
}

/** @param {SiteFilter} filter @param {string} host */
export function hostAllowed(filter, host) {
  return filter.kind === "only" ? filter.domains.some((d) => hostCovered(host, d)) : !filter.except.some((d) => hostCovered(host, d));
}

/** Only http(s) URLs carry a site; everything else (file:, chrome:, data:) is never imported. @param {SiteFilter} filter @param {string} url */
export function urlAllowed(filter, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (u.protocol === "http:" || u.protocol === "https:") && hostAllowed(filter, u.hostname);
}

/**
 * How one table of a copied SQLite database is filtered. A table with no rule is emptied, so a table
 * Chrome adds later can never carry data past the filter.
 * @typedef {{ table: string, keep: "all" }
 *   | { table: string, column: string, holds: "host" | "url" }
 *   | { table: string, sql: string }} TableRule
 * `keep: "all"` is for tables without site data (meta). `column` deletes rows whose host or URL fails
 * the filter. `sql` runs after the rules before it, for child rows that follow a parent table.
 */

/**
 * One importable thing in a Chrome profile. `build` writes the filtered copy of `source` to the temp
 * path that `stage` hands out and returns how many entries it kept. `name` is its key in `import --json`.
 * @typedef {{ count: number, undecryptable?: number }} Built
 * @typedef {{ name: string, source: string, unit: string, build: (ctx: BuildContext) => Promise<Built> }} ImportItem
 * @typedef {{ src: string, dst: string, importedDir: string, filter: SiteFilter, stage: (target: string, extraRemovals?: string[]) => string }} BuildContext
 * `dst` is where the item lands in the agent profile; `stage(target)` registers an absolute target path
 * and returns the temp path to build it at.
 */

/**
 * @param {{ rules: TableRule[], count: string, dropUndecryptable?: string, snapshot?: (filtered: string, ctx: BuildContext) => Promise<void> }} spec
 * `snapshot` runs on the finished filtered copy.
 * @returns {ImportItem["build"]}
 */
function sqliteItem(spec) {
  return async (ctx) => {
    const tmp = ctx.stage(ctx.dst, ["-journal", "-wal", "-shm"].map((s) => ctx.dst + s));
    await sqliteBackup(ctx.src, tmp);
    const { DatabaseSync } = await loadSqlite();
    const db = new DatabaseSync(tmp);
    /** @type {Built} */
    let built;
    try {
      filterDatabase(db, spec.rules, ctx.filter);
      const undecryptable = spec.dropUndecryptable === undefined ? undefined : Number(db.prepare(spec.dropUndecryptable).run().changes);
      db.exec("VACUUM");
      built = { count: Number(/** @type {any} */ (db.prepare(spec.count).get()).n), ...(undecryptable === undefined ? {} : { undecryptable }) };
    } finally {
      db.close();
    }
    await spec.snapshot?.(tmp, ctx);
    return built;
  };
}

/**
 * Applies `rules` in order and empties every other table. Structural `sqlite_` tables are left alone.
 * @param {import("node:sqlite").DatabaseSync} db @param {TableRule[]} rules @param {SiteFilter} filter
 */
export function filterDatabase(db, rules, filter) {
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all().map((r) => String(r.name)),
  );
  db.exec("BEGIN");
  try {
    for (const rule of rules) {
      if (!tables.has(rule.table)) continue;
      if ("column" in rule) {
        const allowed = rule.holds === "host" ? hostAllowed : urlAllowed;
        const del = db.prepare(`DELETE FROM ${quoteId(rule.table)} WHERE rowid = ?`);
        for (const row of db.prepare(`SELECT rowid AS id, ${quoteId(rule.column)} AS v FROM ${quoteId(rule.table)}`).all())
          if (!allowed(filter, String(row.v ?? ""))) del.run(/** @type {number} */ (row.id));
      } else if ("sql" in rule) db.exec(rule.sql);
    }
    const handled = new Set(rules.map((r) => r.table));
    for (const t of tables) if (!handled.has(t)) db.exec(`DELETE FROM ${quoteId(t)}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** @param {string} id */
const quoteId = (id) => `"${id.replace(/"/g, '""')}"`;

/**
 * Writes a consistent copy of the SQLite database `src` to `dst`. `.backup` reads under SQLite's own locks,
 * but the user's Chrome opens its databases with `locking_mode=EXCLUSIVE` and keeps the lock while it runs,
 * so there `.backup` fails with "database is locked". The fallback copies the file with its `-journal` and
 * `-wal` while none of them changes, which is what Chrome would leave after a crash, and backs up from that
 * copy: SQLite rolls back a hot journal and replays the WAL, so the result is the last committed state.
 * `immutable=1` is not used because it ignores both files: it reads half-written transactions and misses
 * commits still in the WAL.
 * @param {string} src @param {string} dst
 */
export async function sqliteBackup(src, dst) {
  if (dst.includes("'")) throw new ImportError(`BATON_HOME must not contain a single quote: ${dst}`);
  try {
    backupFrom(`${fileUri(src)}?mode=ro`, dst);
    return;
  } catch (e) {
    if (!/database is locked/.test(String(/** @type {{ stderr?: unknown }} */ (e).stderr))) throw e;
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "baton-sqlite-"));
  try {
    const copy = path.join(scratch, "db");
    const parts = ["", "-journal", "-wal"];
    await copyWhileQuiet(
      src,
      () => parts.map((s) => stamp(src + s)).join("\n"),
      () => {
        for (const s of parts) copyIfPresent(src + s, copy + s);
      },
    );
    backupFrom(fileUri(copy), dst);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** @param {string} uri @param {string} dst */
function backupFrom(uri, dst) {
  execFileSync("/usr/bin/sqlite3", [uri, `.backup '${dst}'`], { stdio: ["ignore", "ignore", "pipe"] });
}

/** @param {string} file */
const fileUri = (file) => `file:${encodeURI(file).replace(/\?/g, "%3F").replace(/#/g, "%23")}`;

/** @param {string} from @param {string} to */
function copyIfPresent(from, to) {
  fs.rmSync(to, { force: true });
  try {
    fs.copyFileSync(from, to);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
}

/** Size and modification time, or "absent". @param {string} file */
function stamp(file) {
  try {
    const st = fs.statSync(file, { bigint: true });
    return `${st.size}:${st.mtimeNs}`;
  } catch {
    return "absent";
  }
}

/** @type {ImportItem[]} */
export const ITEMS = [
  {
    name: "cookies",
    source: "Cookies",
    unit: "cookies",
    build: sqliteItem({
      rules: [{ table: "meta", keep: "all" }, { table: "cookies", column: "host_key", holds: "host" }],
      count: "SELECT count(*) AS n FROM cookies",
      dropUndecryptable: `DELETE FROM cookies WHERE ${UNDECRYPTABLE_COOKIE}`,
    }),
  },
  {
    name: "history",
    source: "History",
    unit: "history URLs",
    // Downloads, visited_links (which records the referring page), clusters, journeys and sync
    // metadata have no rule, so they are emptied.
    build: sqliteItem({
      rules: [
        { table: "meta", keep: "all" },
        { table: "urls", column: "url", holds: "url" },
        {
          table: "visits",
          sql: `DELETE FROM visits WHERE url NOT IN (SELECT id FROM urls);
            UPDATE visits SET external_referrer_url = NULL WHERE external_referrer_url IS NOT NULL;
            UPDATE visits SET from_visit = 0 WHERE from_visit NOT IN (SELECT id FROM visits);
            UPDATE visits SET opener_visit = 0 WHERE opener_visit NOT IN (SELECT id FROM visits);`,
        },
        { table: "visit_source", sql: "DELETE FROM visit_source WHERE id NOT IN (SELECT id FROM visits)" },
        { table: "keyword_search_terms", sql: "DELETE FROM keyword_search_terms WHERE url_id NOT IN (SELECT id FROM urls)" },
        { table: "segments", sql: "DELETE FROM segments WHERE url_id IS NULL OR url_id NOT IN (SELECT id FROM urls)" },
        { table: "segment_usage", sql: "DELETE FROM segment_usage WHERE segment_id NOT IN (SELECT id FROM segments)" },
        { table: "content_annotations", sql: "DELETE FROM content_annotations WHERE visit_id NOT IN (SELECT id FROM visits)" },
        { table: "context_annotations", sql: "DELETE FROM context_annotations WHERE visit_id NOT IN (SELECT id FROM visits)" },
      ],
      count: "SELECT count(*) AS n FROM urls",
      snapshot: (filtered, ctx) => writeHistorySnapshot(filtered, ctx.stage(path.join(ctx.importedDir, HISTORY_SNAPSHOT))),
    }),
  },
  {
    name: "favicons",
    source: "Favicons",
    unit: "page icons",
    build: sqliteItem({
      rules: [
        { table: "meta", keep: "all" },
        { table: "icon_mapping", column: "page_url", holds: "url" },
        { table: "favicons", sql: "DELETE FROM favicons WHERE id NOT IN (SELECT icon_id FROM icon_mapping WHERE icon_id IS NOT NULL)" },
        { table: "favicon_bitmaps", sql: "DELETE FROM favicon_bitmaps WHERE icon_id NOT IN (SELECT id FROM favicons)" },
      ],
      count: "SELECT count(*) AS n FROM icon_mapping",
    }),
  },
  {
    name: "topSites",
    source: "Top Sites",
    unit: "top sites",
    build: sqliteItem({
      rules: [{ table: "meta", keep: "all" }, { table: "top_sites", column: "url", holds: "url" }],
      count: "SELECT count(*) AS n FROM top_sites",
    }),
  },
  {
    name: "bookmarks",
    source: "Bookmarks",
    unit: "bookmarks",
    build: async (ctx) => {
      const { bookmarks, count } = filterBookmarks(JSON.parse(fs.readFileSync(ctx.src, "utf8")), ctx.filter);
      const text = JSON.stringify(bookmarks, null, 3);
      fs.writeFileSync(ctx.stage(ctx.dst, [`${ctx.dst}.bak`]), text, { mode: 0o600 });
      fs.writeFileSync(ctx.stage(path.join(ctx.importedDir, BOOKMARKS_SNAPSHOT)), text, { mode: 0o600 });
      return { count };
    },
  },
  {
    name: "indexedDB",
    source: "IndexedDB",
    unit: "IndexedDB origins",
    build: async (ctx) => {
      const tmp = ctx.stage(ctx.dst);
      fs.mkdirSync(tmp, { mode: 0o700 });
      const origins = new Set();
      for (const name of fs.readdirSync(ctx.src)) {
        const dir = parseIndexedDbDir(name);
        if (!dir || !hostAllowed(ctx.filter, dir.host)) continue;
        const from = path.join(ctx.src, name);
        const to = path.join(tmp, name);
        await copyWhileQuiet(
          from,
          () => fingerprint(from),
          () => {
            fs.rmSync(to, { recursive: true, force: true });
            fs.cpSync(from, to, { recursive: true, filter: (f) => path.basename(f) !== "LOCK" });
          },
        );
        origins.add(dir.origin);
      }
      return { count: origins.size };
    },
  },
];

/**
 * A first-party origin's directory in a profile's IndexedDB/, e.g. `https_trello.com_0.indexeddb.leveldb`
 * or its `.blob` sibling. Anything else (extensions, files) is not a site's database.
 * @param {string} name
 */
export function parseIndexedDbDir(name) {
  const m = /^(https?)_([a-z0-9.-]+)_(\d+)\.indexeddb\.(leveldb|blob)$/.exec(name);
  return m ? { origin: `${m[1]}://${m[2]}${m[3] === "0" ? "" : `:${m[3]}`}`, host: m[2] } : undefined;
}

/**
 * Runs `copy` until `state` of the source reads the same before and after it, so the copy matches
 * one moment on disk: what Chrome would find after a crash, which LevelDB and SQLite both recover from.
 * @param {string} src @param {() => string} state @param {() => void} copy
 */
async function copyWhileQuiet(src, state, copy) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const before = state();
    copy();
    if (state() === before) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new ImportError(`${src} kept changing while it was copied; quit Chrome and import again`);
}

/** A LevelDB directory's files except LOCK, which is Chrome's, not data. @param {string} dir */
function fingerprint(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== "LOCK")
    .map((e) => {
      const f = path.join(e.parentPath, e.name);
      const st = fs.statSync(f);
      return `${path.relative(dir, f)}:${st.size}:${st.mtimeMs}`;
    })
    .sort()
    .join("\n");
}

const BOOKMARK_KEYS = ["children", "date_added", "date_last_used", "date_modified", "guid", "id", "name", "type", "url"];

/**
 * Keeps url nodes whose URL passes and the folders that still hold one; the three roots always stay.
 * Only known keys are copied, so `checksum`, `sync_metadata` and per-node `meta_info` are dropped.
 * @param {any} file Chrome's parsed Bookmarks JSON @param {SiteFilter} filter
 */
export function filterBookmarks(file, filter) {
  let count = 0;
  /** @param {any} node @returns {any} */
  const pick = (node) => Object.fromEntries(BOOKMARK_KEYS.filter((k) => k in node && k !== "children").map((k) => [k, node[k]]));
  /** @param {any} node @returns {any} */
  const walk = (node) => {
    if (node?.type === "url") {
      if (!urlAllowed(filter, String(node.url ?? ""))) return undefined;
      count++;
      return pick(node);
    }
    if (node?.type !== "folder") return undefined;
    const children = (Array.isArray(node.children) ? node.children : []).map(walk).filter(Boolean);
    return children.length ? { ...pick(node), children } : undefined;
  };
  /** @type {Record<string, any>} */
  const roots = {};
  for (const [key, root] of Object.entries(file?.roots ?? {})) {
    if (root?.type !== "folder") continue;
    roots[key] = walk(root) ?? { ...pick(root), children: [] };
  }
  return { bookmarks: { roots, version: file?.version ?? 1 }, count };
}

const PROFILE_DIR = /^(Default|Profile (\d+))$/;

export const FULL_DISK_ACCESS = `open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"`;

/**
 * macOS lets only apps the user allowed read another app's data, and Chrome's folder carries that
 * protection: reading it fails with EPERM, while stat works.
 * @param {string} chromeDir @returns {{ state: "readable" } | { state: "missing" } | { state: "denied", host: Host }}
 */
export function chromeAccess(chromeDir) {
  try {
    fs.readdirSync(chromeDir);
    return { state: "readable" };
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "ENOENT") return { state: "missing" };
    if (code === "EPERM" || code === "EACCES") return { state: "denied", host: hostApp(process.env) };
    throw e;
  }
}

/** @param {string} chromeDir @param {string} app */
export function chromeDeniedMessage(chromeDir, app) {
  return `macOS does not let ${app} read Google Chrome's profiles in ${chromeDir}. Give ${app} Full Disk Access: run ${FULL_DISK_ACCESS}, turn on ${app}, then quit and reopen it`;
}

/** @param {string} chromeDir */
function assertChromeReadable(chromeDir) {
  const access = chromeAccess(chromeDir);
  if (access.state === "missing") throw new ImportError(`no Chrome profiles in ${chromeDir}; open Google Chrome once, then try again`);
  if (access.state === "denied") throw new BatonError("error", chromeDeniedMessage(chromeDir, access.host.name));
}

/**
 * `agentApp`: an agent's own app, whose shell the user does not run `baton import` in. Only Claude
 * Desktop is known: its shells carry its bundle id (measured on macOS 27.0.1).
 * @typedef {{ name: string, agentApp: boolean }} Host
 */
const AGENT_APPS = new Set(["com.anthropic.claudefordesktop"]);

/**
 * The app macOS asks about for this process: the one that started it, named by the bundle id macOS
 * puts in its environment, such as Terminal, iTerm or Claude.
 * @param {NodeJS.ProcessEnv} env @returns {Host}
 */
export function hostApp(env) {
  const id = env.__CFBundleIdentifier;
  const agentApp = id !== undefined && AGENT_APPS.has(id);
  if (id && /^[\w.-]+$/.test(id)) {
    const found = spawnSync("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${id}'`], { encoding: "utf8", timeout: 2000 }).stdout?.split("\n").find((l) => l.endsWith(".app"));
    if (found) return { name: path.basename(found, ".app"), agentApp };
  }
  const name = env.TERM_PROGRAM === "Apple_Terminal" ? "Terminal" : env.TERM_PROGRAM?.replace(/\.app$/, "") || "the app you run baton in";
  return { name, agentApp };
}

/** `lastUsed` marks the profile Chrome opened last, the likely one to import from. @param {string} chromeDir */
export function listChromeProfiles(chromeDir) {
  assertChromeReadable(chromeDir);
  /** @type {{ info_cache?: Record<string, { name?: string }>, last_used?: string }} */
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(path.join(chromeDir, "Local State"), "utf8")).profile ?? {};
  } catch {}
  const order = (/** @type {string} */ d) => Number(PROFILE_DIR.exec(d)?.[2] ?? -1);
  return fs
    .readdirSync(chromeDir)
    .filter((d) => PROFILE_DIR.test(d))
    .sort((a, b) => order(a) - order(b))
    .map((dir) => ({ dir, name: state.info_cache?.[dir]?.name ?? dir, lastUsed: dir === state.last_used }));
}

/** The source profile directory, refused unless it is one of Chrome's own. @param {string} chromeDir @param {string} fromProfile */
export function chromeProfileDir(chromeDir, fromProfile) {
  if (!PROFILE_DIR.test(fromProfile)) throw new ImportError(`--from must be a Chrome profile directory like "Default" or "Profile 1"; see \`baton profiles\``);
  assertChromeReadable(chromeDir);
  const dir = path.join(chromeDir, fromProfile);
  if (!fs.existsSync(dir)) throw new ImportError(`no Chrome profile at ${dir}`);
  return dir;
}

/**
 * @typedef {{ name: string, unit: string, status: "imported" } & Built | { name: string, unit: string, status: "absent" }} ItemResult
 */

/**
 * Builds every item's filtered copy in a temp path first, then renames them all into place, so a failed
 * or refused import changes nothing. Idempotent: the same arguments produce the same files. An item
 * missing from the source profile leaves the agent profile's copy unchanged.
 * @param {Paths} p @param {{ chromeDir: string, fromProfile: string, filter: SiteFilter }} req
 * @returns {Promise<{ destination: string, items: ItemResult[], perDomain: Map<Domain, number> }>}
 */
export async function importProfile(p, req) {
  if (isProfileInUse(p)) throw new ImportError("the agent browser is running; run `baton stop` first, then import again");
  const srcDir = chromeProfileDir(req.chromeDir, req.fromProfile);

  ensureDirs(p);
  const dstDir = path.join(p.userData, "Default");
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  /** @type {{ tmp: string, dst: string, extraRemovals: string[] }[]} */
  const staged = [];
  /** @param {string} dst @param {string[]} [extraRemovals] */
  const stageAt = (dst, extraRemovals = []) => {
    const tmp = `${dst}.importing`;
    fs.rmSync(tmp, { recursive: true, force: true });
    staged.push({ tmp, dst, extraRemovals });
    return tmp;
  };
  /** @type {ItemResult[]} */
  const results = [];
  try {
    for (const item of ITEMS) {
      const src = path.join(srcDir, item.source);
      if (!fs.existsSync(src)) {
        results.push({ name: item.name, unit: item.unit, status: "absent" });
        continue;
      }
      const built = await item.build({ src, dst: path.join(dstDir, item.source), importedDir: p.imported, filter: req.filter, stage: stageAt });
      results.push({ name: item.name, unit: item.unit, status: "imported", ...built });
    }
    /** @type {import("./imported.js").ImportRecord} */
    const record = { at: new Date().toISOString(), from: req.fromProfile, filter: req.filter };
    fs.writeFileSync(stageAt(path.join(p.imported, IMPORT_RECORD)), JSON.stringify(record), { mode: 0o600 });
    if (isProfileInUse(p)) throw new ImportError("the agent browser started during the import; nothing was changed. Run `baton stop` and import again");
  } catch (e) {
    for (const s of staged) fs.rmSync(s.tmp, { recursive: true, force: true });
    throw e;
  }
  for (const s of staged) commit(s.tmp, s.dst, s.extraRemovals);
  const cookies = results.find((r) => r.name === "cookies")?.status === "imported";
  return { destination: dstDir, items: results, perDomain: cookies ? await cookiesPerDomain(path.join(dstDir, "Cookies"), req.filter) : new Map() };
}

/** Files are replaced by one rename(2). A directory is swapped through `<dst>.old`, which the next import clears. @param {string} tmp @param {string} dst @param {string[]} extraRemovals */
function commit(tmp, dst, extraRemovals) {
  const old = `${dst}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.statSync(tmp).isDirectory()) {
    if (fs.existsSync(dst)) fs.renameSync(dst, old);
    fs.renameSync(tmp, dst);
    fs.rmSync(old, { recursive: true, force: true });
  } else {
    fs.renameSync(tmp, dst);
    fs.chmodSync(dst, 0o600);
  }
  for (const f of extraRemovals) fs.rmSync(f, { recursive: true, force: true });
}

/** @param {string} cookiesFile @param {SiteFilter} filter @returns {Promise<Map<Domain, number>>} */
async function cookiesPerDomain(cookiesFile, filter) {
  /** @type {Map<Domain, number>} */
  const perDomain = new Map();
  if (filter.kind !== "only") return perDomain;
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(cookiesFile, { readOnly: true });
  try {
    const hosts = db.prepare("SELECT host_key AS h FROM cookies").all().map((r) => String(r.h));
    for (const d of filter.domains) perDomain.set(d, hosts.filter((h) => hostCovered(h, d)).length);
  } finally {
    db.close();
  }
  return perDomain;
}

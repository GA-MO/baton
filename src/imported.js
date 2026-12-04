// @ts-check
// Query snapshots under BATON_HOME/imported, written by `baton import` and read by the history and
// bookmarks globals in `baton run`. They hold only what passed the import's site filter, and they never
// touch the agent Chrome's own files, which Chrome may hold locked while it runs. undecryptableCookieHosts
// is the exception: it only reads the agent's Cookies, and its callers expect it to fail while Chrome writes.

import fs from "node:fs";
import path from "node:path";
import { platform } from "./platform/index.js";

export const HISTORY_SNAPSHOT = "history.sqlite";
export const BOOKMARKS_SNAPSHOT = "bookmarks.json";
/** When and from which profile the last import ran, and its site filter. */
export const IMPORT_RECORD = "import.json";

/**
 * A cookie row the agent Chrome cannot decrypt, which it deletes as it starts together with every other
 * cookie of its site (measured on Chrome 158). It reads only v10, the key of the
 * user's Chrome (see launchArgs in browser.js). An empty encrypted_value is a plain cookie, read from `value`.
 */
export const UNDECRYPTABLE_COOKIE = "length(encrypted_value) > 0 AND hex(substr(encrypted_value, 1, 3)) <> hex('v10')";

/** @param {number} n */
export const cookieCount = (n) => `${n} ${n === 1 ? "cookie" : "cookies"}`;

/** @param {string} cookiesFile */
export async function undecryptableCookies(cookiesFile) {
  return (await undecryptableCookieHosts(cookiesFile)).length;
}

/**
 * Throws for a file that is not a database, which Chrome replaces with an empty one.
 * @param {string} cookiesFile @returns {Promise<string[]>}
 */
export async function undecryptableCookieHosts(cookiesFile) {
  if (!fs.existsSync(cookiesFile)) return [];
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(cookiesFile, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cookies'").get()) return [];
    return db.prepare(`SELECT host_key FROM cookies WHERE ${UNDECRYPTABLE_COOKIE}`).all().map((r) => String(r.host_key));
  } finally {
    db.close();
  }
}

/** node:sqlite prints an ExperimentalWarning on load; keep it out of the human's Terminal and the agent's stderr. */
export async function loadSqlite() {
  const emit = process.emitWarning;
  process.emitWarning = /** @type {any} */ ((/** @type {any} */ w, /** @type {any[]} */ ...rest) => {
    if (!String(w).includes("SQLite")) emit.call(process, w, ...rest);
  });
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}

/** Copies the visible URLs of a filtered History database into a small table of its own. @param {string} historyFile @param {string} out */
export async function writeHistorySnapshot(historyFile, out) {
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(out);
  try {
    db.exec("CREATE TABLE history (url TEXT NOT NULL, title TEXT NOT NULL, visit_count INTEGER NOT NULL, last_visit_time INTEGER NOT NULL)");
    db.prepare("ATTACH DATABASE ? AS src").run(historyFile);
    db.exec("INSERT INTO history SELECT url, coalesce(title, ''), visit_count, last_visit_time FROM src.urls WHERE hidden = 0");
    db.exec("DETACH DATABASE src");
  } finally {
    db.close();
  }
}

/** @typedef {{ url: string, title: string, lastVisit: string, visitCount: number }} HistoryEntry */
/** @typedef {{ title: string, url: string, folder: string }} BookmarkEntry */

/** @typedef {{ at: string, from: string, filter: import("./import.js").SiteFilter }} ImportRecord */

/** @param {string} importedDir @returns {ImportRecord | null} */
export function readImportRecord(importedDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(importedDir, IMPORT_RECORD), "utf8"));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
}

/** Chrome stores times as microseconds since 1601-01-01 UTC. */
export const CHROME_EPOCH_OFFSET_MS = 11644473600000;

/**
 * Pages from the imported history, newest visit first. Every word of `query` must appear in the URL
 * or the title, ignoring case; an empty query matches every page.
 * @param {string} importedDir @param {string} [query] @param {{ days?: number, limit?: number }} [opts]
 * @returns {Promise<HistoryEntry[]>}
 */
export async function searchHistory(importedDir, query = "", opts = {}) {
  const words = parseQuery(query, "history.search");
  const limit = parseLimit(opts.limit, "history.search");
  if (opts.days !== undefined && !(typeof opts.days === "number" && opts.days > 0))
    throw new TypeError(`history.search: days must be a positive number, got ${JSON.stringify(opts.days)}`);
  const file = path.join(importedDir, HISTORY_SNAPSHOT);
  if (!fs.existsSync(file)) throw new Error(notImported("history"));
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const where = words.map(() => "(instr(lower(url), ?) > 0 OR instr(lower(title), ?) > 0)");
    /** @type {(string | bigint | number)[]} */
    const params = words.flatMap((w) => [w, w]);
    if (opts.days !== undefined) {
      where.push("last_visit_time >= ?");
      params.push(BigInt(Math.round(Date.now() - opts.days * 86_400_000 + CHROME_EPOCH_OFFSET_MS)) * 1000n);
    }
    // Chrome's microsecond times exceed 2^53, which node:sqlite refuses to return as a number.
    const sql = `SELECT url, title, visit_count, last_visit_time / 1000 AS ms FROM history ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY last_visit_time DESC LIMIT ?`;
    return db
      .prepare(sql)
      .all(...params, limit)
      .map((r) => ({
        url: String(r.url),
        title: String(r.title),
        lastVisit: new Date(Number(r.ms) - CHROME_EPOCH_OFFSET_MS).toISOString(),
        visitCount: Number(r.visit_count),
      }));
  } finally {
    db.close();
  }
}

/**
 * Imported bookmarks in tree order. Every word of `query` must appear in the title, URL or folder path,
 * ignoring case. `folder` is the path from the root, like "Bookmarks bar/Work".
 * @param {string} importedDir @param {string} [query] @param {{ limit?: number }} [opts]
 * @returns {BookmarkEntry[]}
 */
export function searchBookmarks(importedDir, query = "", opts = {}) {
  const words = parseQuery(query, "bookmarks.search");
  const limit = parseLimit(opts.limit, "bookmarks.search");
  const file = path.join(importedDir, BOOKMARKS_SNAPSHOT);
  if (!fs.existsSync(file)) throw new Error(notImported("bookmarks"));
  /** @type {BookmarkEntry[]} */
  const found = [];
  /** @param {any} node @param {string} folder */
  const walk = (node, folder) => {
    if (found.length >= limit) return;
    if (node?.type === "url") {
      const entry = { title: String(node.name ?? ""), url: String(node.url ?? ""), folder };
      const text = `${entry.title}\n${entry.url}\n${folder}`.toLowerCase();
      if (words.every((w) => text.includes(w))) found.push(entry);
    } else if (Array.isArray(node?.children)) {
      const here = folder ? `${folder}/${node.name}` : String(node.name ?? "");
      for (const child of node.children) walk(child, here);
    }
  };
  for (const root of Object.values(JSON.parse(fs.readFileSync(file, "utf8")).roots ?? {})) walk(root, "");
  return found;
}

/** @param {unknown} query @param {string} fn */
function parseQuery(query, fn) {
  if (typeof query !== "string") throw new TypeError(`${fn}: query must be a string, got ${JSON.stringify(query)}`);
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** @param {unknown} limit @param {string} fn */
function parseLimit(limit = 20, fn) {
  if (!(typeof limit === "number" && Number.isInteger(limit) && limit > 0)) throw new TypeError(`${fn}: limit must be a positive integer, got ${JSON.stringify(limit)}`);
  return limit;
}

/** @param {string} what */
const notImported = (what) =>
  `no imported ${what}. Ask the user to run, in their own ${platform.terminal}: baton stop${platform.then}baton import --only <site,...> (or baton import --all)`;

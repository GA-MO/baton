// @ts-check
// Chrome profile data for tests. Databases use the schema Chrome 155 created in a throwaway profile.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { paths } from "../src/store.js";
import { tempDir } from "./tmp.js";

/** A throwaway Chrome dir with one profile, and a throwaway BATON_HOME. */
export function scratch() {
  const root = tempDir("baton-import-");
  const profile = path.join(root, "chrome", "Default");
  fs.mkdirSync(profile, { recursive: true });
  const p = paths(path.join(root, "home"));
  return { root, chromeDir: path.join(root, "chrome"), profile, p, agent: path.join(p.userData, "Default"), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Inserts `row`, filling NOT NULL columns it leaves out with 0. @param {DatabaseSync} db @param {string} table @param {Record<string, any>} row */
export function insert(db, table, row) {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
  const full = { ...Object.fromEntries(cols.filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => [c.name, 0])), ...row };
  const names = Object.keys(full);
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...Object.values(full));
}

/** An empty database with the schema Chrome 155 created in a throwaway profile. @param {string} file @param {string} fixture */
export function chromeDb(file, fixture) {
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(new URL(`fixtures/${fixture}`, import.meta.url), "utf8"));
  return db;
}

/**
 * Holds `file` the way the user's running Chrome does: another process with `locking_mode=EXCLUSIVE`
 * keeps the lock, inside a write transaction whose pages already spilled into the file, so a hot journal
 * sits next to it. `release()` rolls the transaction back and ends the process.
 * @param {string} file @param {string} uncommitted SQL run inside the open transaction
 */
export async function lockLikeChrome(file, uncommitted) {
  const holder = spawn("/usr/bin/sqlite3", [file], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise((resolve) => holder.once("exit", resolve));
  holder.stdin.write(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA cache_size=1; PRAGMA cache_spill=1; BEGIN EXCLUSIVE; COMMIT; BEGIN; ${uncommitted};
    CREATE TABLE spill (x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO spill SELECT randomblob(500) FROM n;
    SELECT 'held';\n`);
  let out = "";
  for await (const chunk of holder.stdout) if ((out += chunk).includes("held")) break;
  return {
    /** What a plain `.backup` reader gets: sqlite3's stderr, or "" when it could read the file. */
    probe: () => {
      try {
        execFileSync("/usr/bin/sqlite3", [`file:${file}?mode=ro`, "SELECT count(*) FROM sqlite_master"], { stdio: ["ignore", "ignore", "pipe"] });
        return "";
      } catch (e) {
        return String(/** @type {{ stderr?: unknown }} */ (e).stderr);
      }
    },
    release: async () => {
      holder.stdin.end();
      await exited;
    },
  };
}

/** @param {string} file @param {string} sql */
export function rows(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all().map((r) => (Object.keys(r).length === 1 ? Object.values(r)[0] : { ...r }));
  } finally {
    db.close();
  }
}

const TITLES = ["Sprint board | Trello", "Cards API", "Trello login", "trello secret - Google Search", "notes"];
export const URLS = [
  [1, "https://trello.com/b/abc/board"],
  [2, "https://api.trello.com/1/cards"],
  [3, "https://trello.com.evil.net/phish"],
  [4, "https://www.google.com/search?q=trello+secret"],
  [5, "file:///Users/me/trello.com/notes.txt"],
];

/**
 * Writes a History database with every child table populated for each of URLS.
 * @param {string} file @param {{ lastVisit?: (id: number) => number }} [opts] last_visit_time in Chrome's microseconds since 1601
 */
export function writeHistory(file, opts = {}) {
  const db = chromeDb(file, "chrome-history.sql");
  insert(db, "meta", { key: "version", value: "70" });
  for (const [id, url] of URLS) insert(db, "urls", { id, url, title: TITLES[Number(id) - 1], visit_count: Number(id), last_visit_time: opts.lastVisit?.(Number(id)) ?? 13400000000000000 + Number(id) });
  for (const [id] of URLS) {
    const v = Number(id) * 10;
    insert(db, "visits", { id: v, url: id, visit_time: 1, from_visit: id === 2 ? 40 : 0, external_referrer_url: id === 1 ? "https://www.google.com/search?q=referrer" : null });
    insert(db, "visit_source", { id: v, source: 0 });
    insert(db, "content_annotations", { visit_id: v, annotation_flags: 0, has_url_keyed_image: 0 });
    insert(db, "context_annotations", { visit_id: v, context_annotation_flags: 0 });
    insert(db, "segments", { id, name: `seg${id}`, url_id: id });
    insert(db, "segment_usage", { id, segment_id: id, time_slot: 0 });
    insert(db, "keyword_search_terms", { keyword_id: 1, url_id: id, term: `term${id}`, normalized_term: `term${id}` });
  }
  insert(db, "downloads", { id: 1, guid: "g", current_path: "/Users/me/Downloads/trello.csv", target_path: "/Users/me/Downloads/trello.csv", hash: "", tab_url: "https://trello.com/b/abc", site_url: "https://trello.com" });
  insert(db, "downloads_url_chains", { id: 1, chain_index: 0, url: "https://trello.com/export.csv" });
  insert(db, "visited_links", { link_url_id: 1, top_level_url: "https://www.google.com/search?q=x", frame_url: "https://www.google.com/" });
  insert(db, "clusters", { cluster_id: 1, should_show_on_prominent_ui_surfaces: 1, label: "Trello and Google", raw_label: "x", triggerability_calculated: 1, originator_cache_guid: "", originator_cluster_id: 0 });
  insert(db, "history_sync_metadata", { storage_key: 1, value: "x" });
  db.close();
}

const url = (/** @type {string} */ name, /** @type {string} */ u) => ({ type: "url", id: name, guid: name, name, url: u, date_added: "1", meta_info: { power_bookmark_meta: "secret" } });
const folder = (/** @type {string} */ name, /** @type {any[]} */ children) => ({ type: "folder", id: name, guid: name, name, children, date_added: "1", date_modified: "2" });

/** A Bookmarks file in Chrome's format, with trello and lookalike bookmarks at several depths. */
export const BOOKMARKS = {
  checksum: "0123456789abcdef",
  sync_metadata: "c2VjcmV0IHN5bmM=",
  version: 1,
  roots: {
    bookmark_bar: folder("Bookmarks bar", [
      url("Board", "https://trello.com/b/abc/board"),
      folder("Work", [url("Backoffice", "https://backoffice.trello.com/admin"), url("Bank", "https://mybank.co.th/")]),
      folder("Only others", [url("Phish", "https://trello.com.evil.net/"), url("Local", "file:///Users/me/trello.com.html")]),
    ]),
    other: folder("Other bookmarks", [url("Google", "https://google.com/")]),
    synced: folder("Mobile bookmarks", []),
  },
};


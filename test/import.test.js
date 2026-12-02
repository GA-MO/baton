// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ImportError, filterDatabase, importProfile, parseDomains, urlAllowed } from "../src/import.js";
import { BOOKMARKS, chromeDb, insert, lockLikeChrome, rows, scratch, writeHistory } from "./chrome-fixtures.js";

/** @typedef {import("../src/import.js").SiteFilter} SiteFilter */
const only = (/** @type {string} */ csv) => /** @type {SiteFilter} */ ({ kind: "only", domains: parseDomains(csv) });
const except = (/** @type {string} */ csv) => /** @type {SiteFilter} */ ({ kind: "all", except: csv ? parseDomains(csv) : [] });

test("domain parsing normalizes and rejects anything that is not a plain domain", () => {
  assert.deepEqual(parseDomains(" Trello.com, .atlassian.com,trello.com "), ["trello.com", "atlassian.com"]);
  for (const bad of ["*.trello.com", "trello.com'--", "https://trello.com", "trello.com/b", "localhost", "trello.com:443", "", " , "])
    assert.throws(() => parseDomains(bad), ImportError, bad);
});

const HOSTS = ["trello.com", ".trello.com", "api.trello.com", "eviltrello.com", "trello.com.evil.net", "trello.com.", ".atlassian.com", "google.com", "id.atlassian.com"];

/** @param {SiteFilter} filter */
function keptCookieHosts(filter) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT)");
  const insert = db.prepare("INSERT INTO cookies VALUES (?, 'c')");
  for (const h of HOSTS) insert.run(h);
  filterDatabase(db, [{ table: "cookies", column: "host_key", holds: "host" }], filter);
  return db.prepare("SELECT host_key FROM cookies ORDER BY host_key").all().map((r) => r.host_key);
}

test("--only keeps exactly the listed hosts and their subdomains", () => {
  assert.deepEqual(keptCookieHosts(only("trello.com,atlassian.com")), [".atlassian.com", ".trello.com", "api.trello.com", "id.atlassian.com", "trello.com", "trello.com."]);
});

test("--all keeps every host, and --except removes exactly the listed hosts and their subdomains", () => {
  assert.deepEqual(keptCookieHosts(except("")), [...HOSTS].sort());
  assert.deepEqual(keptCookieHosts(except("trello.com")), [".atlassian.com", "eviltrello.com", "google.com", "id.atlassian.com", "trello.com.evil.net"]);
});

test("URLs pass only for http(s) on an allowed host", () => {
  const f = only("trello.com");
  for (const url of ["https://trello.com/b/1", "http://api.trello.com:8080/x", "https://TRELLO.com./", "https://user:pw@trello.com/"]) assert.ok(urlAllowed(f, url), url);
  for (const url of ["https://trello.com.evil.net/", "https://eviltrello.com/", "https://evil.net/?u=https://trello.com/", "https://evil.net/#trello.com", "file:///trello.com/x", "chrome://trello.com", "not a url", "https://trello.com@evil.net/"])
    assert.ok(!urlAllowed(f, url), url);
  assert.ok(!urlAllowed(except("trello.com"), "https://TRELLO.COM./b"));
  assert.ok(!urlAllowed(except("trello.com"), "file:///etc/passwd"));
});

test("a table without a rule is emptied, a keep-all table is kept", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');
    CREATE TABLE cookies (host_key TEXT); INSERT INTO cookies VALUES ('trello.com'), ('google.com');
    CREATE TABLE "future ""table""" (url TEXT); INSERT INTO "future ""table""" VALUES ('https://google.com/secret')`);
  filterDatabase(db, [{ table: "meta", keep: "all" }, { table: "cookies", column: "host_key", holds: "host" }, { table: "absent", keep: "all" }], only("trello.com"));
  assert.equal(db.prepare('SELECT count(*) AS n FROM "future ""table"""').get()?.n, 0);
  assert.deepEqual(db.prepare("SELECT value FROM meta").all().map((r) => r.value), ["24"]);
  assert.deepEqual(db.prepare("SELECT host_key FROM cookies").all().map((r) => r.host_key), ["trello.com"]);
});

test("import replaces the agent's Cookies with the filtered copy, and is idempotent", async () => {
  const s = scratch();
  try {
    const db = new DatabaseSync(path.join(s.profile, "Cookies"));
    db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
    for (const h of HOSTS) db.prepare("INSERT INTO cookies VALUES (?, 'sid', x'00')").run(h);
    db.close();
    for (let i = 0; i < 2; i++) {
      const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
      assert.deepEqual(r.items.find((it) => it.name === "cookies"), { name: "cookies", unit: "cookies", status: "imported", count: 4 });
      assert.deepEqual([...r.perDomain], [["trello.com", 4]]);
    }
    const out = new DatabaseSync(path.join(s.agent, "Cookies"), { readOnly: true });
    assert.deepEqual(out.prepare("SELECT host_key FROM cookies ORDER BY host_key").all().map((r) => r.host_key), [".trello.com", "api.trello.com", "trello.com", "trello.com."]);
    out.close();
    assert.deepEqual(fs.readdirSync(s.agent).filter((f) => f.endsWith(".importing")), []);
  } finally {
    s.cleanup();
  }
});

test("history keeps allowed URLs, their child rows, and nothing else", async () => {
  const s = scratch();
  try {
    writeHistory(path.join(s.profile, "History"));
    const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
    assert.deepEqual(r.items.find((it) => it.name === "history"), { name: "history", unit: "history URLs", status: "imported", count: 2 });
    const h = path.join(s.agent, "History");
    assert.deepEqual(rows(h, "SELECT id FROM urls ORDER BY id"), [1, 2]);
    assert.deepEqual(rows(h, "SELECT id, from_visit, external_referrer_url FROM visits ORDER BY id"), [
      { id: 10, from_visit: 0, external_referrer_url: null },
      { id: 20, from_visit: 0, external_referrer_url: null },
    ]);
    for (const [table, col] of [["visit_source", "id"], ["content_annotations", "visit_id"], ["context_annotations", "visit_id"]])
      assert.deepEqual(rows(h, `SELECT ${col} FROM ${table} ORDER BY 1`), [10, 20], table);
    assert.deepEqual(rows(h, "SELECT url_id FROM keyword_search_terms ORDER BY 1"), [1, 2]);
    assert.deepEqual(rows(h, "SELECT id FROM segments ORDER BY 1"), [1, 2]);
    assert.deepEqual(rows(h, "SELECT segment_id FROM segment_usage ORDER BY 1"), [1, 2]);
    for (const table of ["downloads", "downloads_url_chains", "visited_links", "clusters", "history_sync_metadata"])
      assert.deepEqual(rows(h, `SELECT count(*) FROM ${table}`), [0], table);
    assert.deepEqual(rows(h, "SELECT value FROM meta WHERE key = 'version'"), ["70"]);
    const bytes = fs.readFileSync(h).toString("latin1");
    for (const leak of ["google.com", "evil.net", "notes.txt", "Downloads"]) assert.ok(!bytes.includes(leak), `${leak} is still in the file's free pages`);
  } finally {
    s.cleanup();
  }
});

test("import copies Cookies and History that the user's Chrome holds locked mid-write, without the uncommitted rows", async () => {
  const s = scratch();
  try {
    const cookies = path.join(s.profile, "Cookies");
    const db = new DatabaseSync(cookies);
    db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
    for (const h of HOSTS) db.prepare("INSERT INTO cookies VALUES (?, 'sid', x'00')").run(h);
    db.close();
    writeHistory(path.join(s.profile, "History"));
    const chrome = [
      await lockLikeChrome(cookies, "INSERT INTO cookies VALUES ('trello.com', 'uncommitted', x'00')"),
      await lockLikeChrome(path.join(s.profile, "History"), "INSERT INTO urls (id, url, title, last_visit_time) VALUES (99, 'https://trello.com/uncommitted', '', 0)"),
    ];
    try {
      for (const c of chrome) assert.match(c.probe(), /database is locked/);
      const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
      const counts = Object.fromEntries(r.items.map((it) => [it.name, it.status === "imported" ? it.count : it.status]));
      assert.deepEqual([counts.cookies, counts.history], [4, 2]);
      assert.deepEqual(rows(path.join(s.agent, "Cookies"), "SELECT DISTINCT name FROM cookies"), ["sid"]);
      assert.deepEqual(rows(path.join(s.agent, "History"), "SELECT id FROM urls ORDER BY id"), [1, 2]);
      assert.deepEqual(rows(path.join(s.agent, "History"), "SELECT count(*) FROM sqlite_master WHERE name = 'spill'"), [0]);
    } finally {
      for (const c of chrome) await c.release();
    }
  } finally {
    s.cleanup();
  }
});

test("favicons and top sites keep only allowed pages", async () => {
  const s = scratch();
  try {
    const fav = chromeDb(path.join(s.profile, "Favicons"), "chrome-favicons.sql");
    insert(fav, "favicons", { id: 1, url: "https://cdn.trello-assets.net/favicon.ico" });
    insert(fav, "favicons", { id: 2, url: "https://www.google.com/favicon.ico" });
    insert(fav, "favicon_bitmaps", { id: 1, icon_id: 1, image_data: "png1" });
    insert(fav, "favicon_bitmaps", { id: 2, icon_id: 2, image_data: "png2" });
    insert(fav, "icon_mapping", { id: 1, page_url: "https://trello.com/b/abc", icon_id: 1 });
    insert(fav, "icon_mapping", { id: 2, page_url: "https://trello.com/b/none", icon_id: null });
    insert(fav, "icon_mapping", { id: 3, page_url: "https://www.google.com/", icon_id: 2 });
    fav.close();
    const top = chromeDb(path.join(s.profile, "Top Sites"), "chrome-top-sites.sql");
    insert(top, "top_sites", { url: "https://trello.com/", url_rank: 0, title: "Trello" });
    insert(top, "top_sites", { url: "https://www.google.com/", url_rank: 1, title: "Google" });
    top.close();

    const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
    const counts = Object.fromEntries(r.items.map((it) => [it.name, it.status === "imported" ? it.count : it.status]));
    assert.deepEqual([counts.cookies, counts.favicons, counts.topSites], ["absent", 2, 1]);
    const f = path.join(s.agent, "Favicons");
    assert.deepEqual(rows(f, "SELECT id FROM icon_mapping ORDER BY 1"), [1, 2]);
    assert.deepEqual(rows(f, "SELECT id FROM favicons"), [1]);
    assert.deepEqual(rows(f, "SELECT icon_id FROM favicon_bitmaps"), [1]);
    assert.deepEqual(rows(path.join(s.agent, "Top Sites"), "SELECT title FROM top_sites"), ["Trello"]);
  } finally {
    s.cleanup();
  }
});

test("bookmarks keep allowed URLs and the folders that hold them, with no sync or meta data", async () => {
  const s = scratch();
  try {
    fs.writeFileSync(path.join(s.profile, "Bookmarks"), JSON.stringify(BOOKMARKS));
    fs.mkdirSync(s.agent, { recursive: true });
    fs.writeFileSync(path.join(s.agent, "Bookmarks.bak"), JSON.stringify(BOOKMARKS));
    const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
    assert.deepEqual(r.items.find((it) => it.name === "bookmarks"), { name: "bookmarks", unit: "bookmarks", status: "imported", count: 2 });
    const out = JSON.parse(fs.readFileSync(path.join(s.agent, "Bookmarks"), "utf8"));
    const strip = (/** @type {any} */ n) => ({ name: n.name, ...(n.url ? { url: n.url } : { children: n.children.map(strip) }) });
    assert.deepEqual(Object.fromEntries(Object.entries(out.roots).map(([k, v]) => [k, strip(v)])), {
      bookmark_bar: { name: "Bookmarks bar", children: [{ name: "Board", url: "https://trello.com/b/abc/board" }, { name: "Work", children: [{ name: "Backoffice", url: "https://backoffice.trello.com/admin" }] }] },
      other: { name: "Other bookmarks", children: [] },
      synced: { name: "Mobile bookmarks", children: [] },
    });
    const text = JSON.stringify(out);
    for (const leak of ["checksum", "sync_metadata", "meta_info", "secret"]) assert.ok(!text.includes(leak), leak);
    assert.equal(out.roots.bookmark_bar.children[0].guid, "Board");
    assert.ok(!fs.existsSync(path.join(s.agent, "Bookmarks.bak")), "a stale backup would let Chrome restore unfiltered bookmarks");
  } finally {
    s.cleanup();
  }
});

const IDB_DIRS = [
  "https_trello.com_0.indexeddb.leveldb",
  "https_trello.com_0.indexeddb.blob",
  "https_api.trello.com_8443.indexeddb.leveldb",
  "http_trello.com_0.indexeddb.leveldb",
  "https_trello.com.evil.net_0.indexeddb.leveldb",
  "https_eviltrello.com_0.indexeddb.leveldb",
  "https_google.com_0.indexeddb.leveldb",
  "chrome-extension_abcdefghijklmnop_0.indexeddb.leveldb",
  "https_trello.com_0.indexeddb.leveldb.bak",
];

test("IndexedDB copies exactly the allowed origins' directories and replaces the agent's", async () => {
  const s = scratch();
  try {
    for (const d of IDB_DIRS) {
      fs.mkdirSync(path.join(s.profile, "IndexedDB", d, "sub"), { recursive: true });
      fs.writeFileSync(path.join(s.profile, "IndexedDB", d, "000003.log"), d);
      fs.writeFileSync(path.join(s.profile, "IndexedDB", d, "sub", "1"), "blob");
      fs.writeFileSync(path.join(s.profile, "IndexedDB", d, "LOCK"), "");
    }
    fs.mkdirSync(path.join(s.agent, "IndexedDB", "https_stale.com_0.indexeddb.leveldb"), { recursive: true });

    const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
    assert.deepEqual(r.items.find((it) => it.name === "indexedDB"), { name: "indexedDB", unit: "IndexedDB origins", status: "imported", count: 3 });
    const idb = path.join(s.agent, "IndexedDB");
    assert.deepEqual(fs.readdirSync(idb).sort(), [
      "http_trello.com_0.indexeddb.leveldb",
      "https_api.trello.com_8443.indexeddb.leveldb",
      "https_trello.com_0.indexeddb.blob",
      "https_trello.com_0.indexeddb.leveldb",
    ]);
    assert.equal(fs.readFileSync(path.join(idb, "https_trello.com_0.indexeddb.blob", "sub", "1"), "utf8"), "blob");
    assert.ok(!fs.existsSync(path.join(idb, "https_trello.com_0.indexeddb.leveldb", "LOCK")));
    assert.ok(!fs.existsSync(`${idb}.old`) && !fs.existsSync(`${idb}.importing`));

    await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: except("trello.com") });
    assert.deepEqual(fs.readdirSync(idb).sort(), ["https_eviltrello.com_0.indexeddb.leveldb", "https_google.com_0.indexeddb.leveldb", "https_trello.com.evil.net_0.indexeddb.leveldb"]);
  } finally {
    s.cleanup();
  }
});

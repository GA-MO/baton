// @ts-check
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { execFile, spawn } from "node:child_process";
import http from "node:http";
import { withCdp } from "../src/browser.js";
import { ImportError, filterDatabase, importProfile, parseDomains, urlAllowed } from "../src/import.js";
import { platform } from "../src/platform/index.js";
import { BOOKMARKS, chromeDb, insert, lockLikeChrome, rows, scratch, writeHistory } from "./chrome-fixtures.js";
import { baton } from "./cli-helper.js";
import { tempDir } from "./tmp.js";

/** @typedef {import("../src/import.js").SiteFilter} SiteFilter */
const COPIES_COOKIES = platform.signIns.copied;
const NO_COOKIES = !COPIES_COOKIES && "Chrome on Windows locks sign-ins to the user's own Chrome, so import copies no cookies there";
const HELD = process.platform === "win32" && "the test holds the file with the sqlite3 command, which Windows lacks";
const MAC_ONLY = process.platform !== "darwin" && "Full Disk Access and Chrome's second cookie key are macOS's";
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

test("import replaces the agent's Cookies with the filtered copy, and is idempotent", { skip: NO_COOKIES }, async () => {
  const s = scratch();
  try {
    const db = new DatabaseSync(path.join(s.profile, "Cookies"));
    db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
    for (const h of HOSTS) db.prepare("INSERT INTO cookies VALUES (?, 'sid', CAST('v10' AS BLOB) || x'00')").run(h);
    db.close();
    for (let i = 0; i < 2; i++) {
      const r = await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: only("trello.com") });
      assert.deepEqual(r.items.find((it) => it.name === "cookies"), { name: "cookies", unit: "cookies", status: "imported", count: 4, undecryptable: 0 });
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

test("where no other Chrome can read the user's cookies, import keeps the agent's own sign-ins and says why and what to do instead", { skip: COPIES_COOKIES && "macOS's Chrome reads the user's cookies, so import copies them" }, () => {
  const s = scratch();
  try {
    const source = path.join(s.profile, ...platform.cookiesFile);
    const own = path.join(s.agent, ...platform.cookiesFile);
    for (const [file, name] of [[source, "users-own"], [own, "signed-in-in-the-agent"]]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)");
      db.prepare("INSERT INTO cookies VALUES ('trello.com', ?, '', ?)").run(name, Buffer.concat([Buffer.from(name === "users-own" ? "v20" : "v10"), Buffer.alloc(48, 7)]));
      db.close();
    }
    writeHistory(path.join(s.profile, "History"));
    const { why, instead } = /** @type {{ why: string, instead: string }} */ (platform.signIns);
    const said = `${why}. ${instead}`;

    const json = baton(["import", "--only", "trello.com", "--chrome-dir", s.chromeDir, "--json"], { BATON_HOME: s.p.home });
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(json.json(), { items: { cookies: null, history: 2, favicons: null, topSites: null, bookmarks: null, indexedDB: null }, unavailable: { cookies: said } });
    assert.deepEqual(rows(own, "SELECT name FROM cookies"), ["signed-in-in-the-agent"]);

    const text = baton(["import", "--only", "trello.com", "--chrome-dir", s.chromeDir], { BATON_HOME: s.p.home });
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout.replace(/\s+/g, " "), /– cookies not copied, left unchanged ↳ Chrome on Windows locks your sign-ins to your own Chrome \(App-Bound Encryption, Chrome 127 and later\)/);
    assert.deepEqual(rows(own, "SELECT name FROM cookies"), ["signed-in-in-the-agent"]);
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

test("import copies Cookies and History that the user's Chrome holds locked mid-write, without the uncommitted rows", { skip: HELD || NO_COOKIES }, async () => {
  const s = scratch();
  try {
    const cookies = path.join(s.profile, "Cookies");
    const db = new DatabaseSync(cookies);
    db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
    for (const h of HOSTS) db.prepare("INSERT INTO cookies VALUES (?, 'sid', CAST('v10' AS BLOB) || x'00')").run(h);
    db.close();
    writeHistory(path.join(s.profile, "History"));
    const chrome = [
      await lockLikeChrome(cookies, "INSERT INTO cookies VALUES ('trello.com', 'uncommitted', CAST('v10' AS BLOB) || x'00')"),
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
    assert.deepEqual([counts.cookies, counts.favicons, counts.topSites], [COPIES_COOKIES ? "absent" : "unavailable", 2, 1]);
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

test("profiles, sites and import name the app to give Full Disk Access when macOS will not let them read Chrome's folder", { skip: MAC_ONLY }, () => {
  const chromeDir = tempDir("baton-locked-chrome-");
  fs.mkdirSync(path.join(chromeDir, "Default"));
  fs.chmodSync(chromeDir, 0o000);
  try {
    const env = { __CFBundleIdentifier: "", TERM_PROGRAM: "Apple_Terminal" };
    for (const args of [["profiles"], ["sites", "--from", "Default"], ["import", "--only", "github.com"]]) {
      const r = baton([...args, "--chrome-dir", chromeDir], env);
      assert.equal(r.status, 1, args[0]);
      assert.equal(r.stderr, `baton: macOS does not let Terminal read Google Chrome's profiles in ${chromeDir}. Give Terminal Full Disk Access: run open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles", turn on Terminal, then quit and reopen it\n`, args[0]);
    }
    const json = baton(["profiles", "--json", "--chrome-dir", chromeDir], { __CFBundleIdentifier: "", TERM_PROGRAM: "iTerm.app" });
    assert.match(JSON.parse(json.stdout).error.message, /^macOS does not let iTerm read /);
  } finally {
    fs.chmodSync(chromeDir, 0o700);
  }
  const missing = baton(["profiles", "--chrome-dir", path.join(chromeDir, "nope")]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no Chrome profiles in .*nope; open Google Chrome once, then try again/);
});

test("import leaves out the cookies the agent Chrome cannot decrypt and says how many, instead of a count Chrome later drops to 0", { skip: NO_COOKIES }, () => {
  const s = scratch();
  try {
    const db = new DatabaseSync(path.join(s.profile, "Cookies"));
    db.exec("CREATE TABLE meta (key TEXT, value TEXT); CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)");
    const add = db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?)");
    const sealed = (/** @type {string} */ version) => Buffer.concat([Buffer.from(version), Buffer.alloc(48, 7)]);
    add.run("trello.com", "own-folder", "", sealed("v10"));
    add.run("trello.com", "plain", "visible", Buffer.alloc(0));
    add.run("trello.com", "other-folder", "", sealed("v11"));
    add.run(".trello.com", "other-folder-too", "", sealed("v11"));
    add.run("trello.com", "app-bound", "", sealed("v20"));
    add.run("trello.com", "truncated", "", Buffer.from("v1"));
    add.run("google.com", "filtered-anyway", "", sealed("v11"));
    db.close();

    const json = baton(["import", "--only", "trello.com", "--chrome-dir", s.chromeDir, "--json"], { BATON_HOME: s.p.home });
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(json.json(), { items: { cookies: 2, history: null, favicons: null, topSites: null, bookmarks: null, indexedDB: null }, undecryptable: { cookies: 4 } });
    assert.deepEqual(rows(path.join(s.agent, "Cookies"), "SELECT name FROM cookies ORDER BY name"), ["own-folder", "plain"]);

    const text = baton(["import", "--only", "trello.com", "--chrome-dir", s.chromeDir], { BATON_HOME: s.p.home });
    assert.equal(text.status, 0, text.stderr);
    const said = text.stdout.replace(/\s+/g, " ");
    assert.match(said, /✘ cookies 2 copied; 4 left out ↳ the agent Chrome cannot decrypt them: .* Sign in to those sites in the agent browser instead/);
    assert.match(said, /Cookies per site trello\.com 2 /);
  } finally {
    s.cleanup();
  }
});

// Past home.test.js's, browser.test.js's and beforeunload.test.js's, because test files run at the same time.
const CHROME_PORT = process.env.BATON_E2E_PORT && Number(process.env.BATON_E2E_PORT) + 3;

test(
  "a site signed in to in the user's Chrome is still signed in after the agent Chrome opens and quits",
  { skip: NO_COOKIES || (CHROME_PORT ? false : "set BATON_E2E_PORT to a free port, and the next three free, to launch a real Chrome") },
  async () => {
    const root = tempDir("baton-signed-in-");
    const server = http.createServer((req, res) => {
      if (req.url === "/sign-in") return res.writeHead(200, { "set-cookie": "sid=signed-in; Max-Age=3600; Path=/", "content-type": "text/html" }).end("<title>signed in</title>");
      res.writeHead(200, { "content-type": "text/html" }).end(`<title>${req.headers.cookie ?? "signed out"}</title>`);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
    const site = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;
    const env = { ...process.env, BATON_HOME: path.join(root, "home"), BATON_PORT: String(CHROME_PORT), BATON_NOTIFY: "off" };
    const bin = fileURLToPath(new URL("../bin/baton.js", import.meta.url));
    /** @param {string[]} args @returns {Promise<{ status: number, stdout: string, stderr: string }>} */
    const cli = (...args) =>
      new Promise((resolve) =>
        execFile(process.execPath, [bin, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) => resolve({ status: err ? Number(/** @type {any} */ (err).code) : 0, stdout, stderr })),
      );
    const agentCookies = path.join(root, "home", "user-data", "Default", "Cookies");
    /** @type {import("node:child_process").ChildProcess | undefined} */
    let users;
    try {
      // Chrome 158 encrypts with the Keychain's v10 key only in its own folder; this flag gives a scratch folder the same key.
      users = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
        `--user-data-dir=${path.join(root, "chrome")}`,
        `--remote-debugging-port=${CHROME_PORT}`,
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=KeychainKeyProviderUserDataDirProtection",
        `${site}/sign-in`,
      ], { stdio: "ignore" });
      const quit = new Promise((r) => users?.once("exit", r));
      let ws = "";
      for (let i = 0; i < 100 && !ws; i++) {
        ws = await fetch(`http://127.0.0.1:${CHROME_PORT}/json/version`).then((r) => r.json()).then((v) => v.webSocketDebuggerUrl, () => "");
        if (!ws) await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(ws, "the user's Chrome opened its debugging port");
      await withCdp(ws, async (send) => {
        for (let i = 0; i < 100; i++) {
          const { cookies } = await send("Storage.getCookies");
          if (cookies.some((/** @type {{ name: string }} */ c) => c.name === "sid")) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.fail("the user's Chrome never got the sign-in cookie");
      });
      await withCdp(ws, (send) => send("Browser.close")).catch(() => {});
      await quit;
      assert.deepEqual(rows(path.join(root, "chrome", "Default", "Cookies"), "SELECT CAST(substr(encrypted_value, 1, 3) AS TEXT) FROM cookies"), ["v10"]);

      const imported = await cli("import", "--all", "--chrome-dir", path.join(root, "chrome"), "--json");
      assert.equal(imported.status, 0, imported.stderr);
      assert.deepEqual(JSON.parse(imported.stdout).items.cookies, 1);
      const agentDb = new DatabaseSync(agentCookies);
      agentDb.prepare("INSERT INTO cookies (creation_utc, host_key, top_frame_site_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite, source_scheme, source_port, last_update_utc, source_type, has_cross_site_ancestor) SELECT creation_utc, 'example.org', top_frame_site_key, 'written-before-the-fix', value, CAST(CAST('v11' AS BLOB) || substr(encrypted_value, 4) AS BLOB), path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite, source_scheme, source_port, last_update_utc, source_type, has_cross_site_ancestor FROM cookies").run();
      agentDb.close();

      const run = await cli("run", "-e", `const t = await taskSpace("signed-in"); const p = t.page("p1"); await p.goto("${site}/"); console.log(await p.title()); await t.finish({ keep: [] });`);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "sid=signed-in", "the agent Chrome sent the imported cookie");
      assert.match(run.stderr, /baton: the agent Chrome deletes 1 cookie as it starts, and the other cookies of their sites, because they use a key it does not read/);
      assert.equal((await cli("stop")).status, 0);
      assert.deepEqual(rows(agentCookies, "SELECT name FROM cookies"), ["sid"], "the imported cookie is still on disk after the agent Chrome quit, and the v11 one is gone");
    } finally {
      users?.kill();
      await cli("stop");
      await new Promise((r) => server.close(r));
    }
  },
);

test("doctor fails sign-ins while the agent profile holds cookies the agent Chrome would delete, and passes once they are gone", { skip: MAC_ONLY }, async () => {
  const s = scratch();
  try {
    fs.mkdirSync(s.agent, { recursive: true });
    const db = new DatabaseSync(path.join(s.agent, "Cookies"));
    db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)");
    const add = db.prepare("INSERT INTO cookies VALUES ('trello.com', ?, '', ?)");
    add.run("v10", Buffer.concat([Buffer.from("v10"), Buffer.alloc(48)]));
    add.run("v11", Buffer.concat([Buffer.from("v11"), Buffer.alloc(48)]));
    add.run("v11-too", Buffer.concat([Buffer.from("v11"), Buffer.alloc(48)]));
    db.close();
    const where = ["--home-dir", s.root, "--apps-dir", s.root, "--chrome-dir", s.chromeDir, "--json"];
    const signIns = () => baton(["doctor", ...where], { BATON_HOME: s.p.home }).json().checks.find((/** @type {{ id: string }} */ c) => c.id === "sign-ins");

    const failing = signIns();
    assert.equal(failing.status, "fail");
    assert.match(failing.detail, /^2 cookies in the agent browser use a key the agent Chrome does not read, so it deletes them and the other cookies of their sites when it starts/);
    assert.equal(failing.command, "baton stop && baton import --only trello.com");

    const fix = new DatabaseSync(path.join(s.agent, "Cookies"));
    fix.exec("DELETE FROM cookies WHERE name LIKE 'v11%'");
    fix.close();
    assert.equal(signIns().status, "off");

    const held = await lockLikeChrome(path.join(s.agent, "Cookies"), "INSERT INTO cookies VALUES ('trello.com', 'mid-write', '', x'00')");
    try {
      assert.match(held.probe(), /database is locked/);
      assert.equal(signIns().status, "off", "a Cookies file Chrome is writing is not reported as unreadable");
    } finally {
      await held.release();
    }

    fs.writeFileSync(path.join(s.agent, "Cookies"), "not a database");
    const broken = signIns();
    assert.equal(broken.status, "fail");
    assert.match(broken.detail, /^The agent browser's cookies cannot be read \(file is not a database in .*Cookies\), so the agent Chrome starts with none$/);

    fs.writeFileSync(path.join(s.agent, "Cookies"), "");
    assert.equal(signIns().status, "off", "an empty file is a profile with no cookies yet");
  } finally {
    s.cleanup();
  }
});

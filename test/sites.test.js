// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { listChromeProfiles } from "../src/import.js";
import { CHROME_EPOCH_OFFSET_MS } from "../src/imported.js";
import { registrableDomain, siteVisits } from "../src/sites.js";
import { chromeDb, insert, lockLikeChrome, scratch } from "./chrome-fixtures.js";
import { baton } from "./cli-helper.js";

test("hosts group by registrable domain, including two-label suffixes, and lookalikes stay apart", () => {
  const cases = {
    "trello.com": "trello.com",
    "api.trello.com": "trello.com",
    "WWW.Trello.com.": "trello.com",
    "trello.com.evil.net": "evil.net",
    "eviltrello.com": "eviltrello.com",
    "mybank.co.th": "mybank.co.th",
    "www.example.co.th": "example.co.th",
    "a.b.example.co.th": "example.co.th",
    "co.th": "co.th",
    "evilco.th": "evilco.th",
    "co.th.evil.net": "evil.net",
    "mybank.co.th.evil.net": "evil.net",
    "www.chula.ac.th": "chula.ac.th",
    "www.rd.go.th": "rd.go.th",
    "news.bbc.co.uk": "bbc.co.uk",
    "shop.example.com.au": "example.com.au",
    "www.yahoo.co.jp": "yahoo.co.jp",
    localhost: "localhost",
    "192.168.1.10": "192.168.1.10",
    "[::1]": "[::1]",
  };
  for (const [host, domain] of Object.entries(cases)) assert.equal(registrableDomain(host), domain, host);
});

const DAY = 86_400_000;
/** Chrome's microseconds since 1601 for `msAgo` before now. @param {number} msAgo */
const chromeTime = (msAgo) => (BigInt(Date.now() - msAgo + CHROME_EPOCH_OFFSET_MS) * 1000n).toString();

/** @param {string} file @param {[string, number[]][]} pages url and each visit's age in days */
function writeVisits(file, pages) {
  const db = chromeDb(file, "chrome-history.sql");
  let visitId = 1;
  pages.forEach(([url, ages], i) => {
    db.prepare("INSERT INTO urls (id, url, title, visit_count, last_visit_time) VALUES (?, ?, '', ?, 0)").run(i + 1, url, ages.length);
    for (const age of ages) db.prepare("INSERT INTO visits (id, url, visit_time) VALUES (?, ?, ?)").run(visitId++, i + 1, BigInt(chromeTime(age * DAY)));
  });
  db.close();
}

const PAGES = /** @type {[string, number[]][]} */ ([
  ["https://api.trello.com/1/cards", [0.5]],
  ["https://trello.com/b/1", [1, 2, 3]],
  ["https://www.example.co.th/th/personal", [4, 5]],
  ["https://mybank.co.th/login", [10]],
  ["https://trello.com.evil.net/phish", [1, 1, 1, 1, 1]],
  ["https://evilco.th/", [2]],
  ["http://localhost:3000/", [3]],
  ["file:///Users/me/trello.com/notes.txt", [1, 1, 1, 1, 1, 1, 1, 1]],
  ["chrome://settings/", [1, 1, 1, 1, 1, 1, 1, 1]],
  ["https://old.example.org/", [200, 300]],
]);

test("sites counts visits per domain in the window, newest visit first among ties, while the source database is being written", async () => {
  const s = scratch();
  try {
    const history = path.join(s.profile, "History");
    writeVisits(history, PAGES);
    const chrome = new DatabaseSync(history);
    chrome.exec("BEGIN IMMEDIATE");
    insert(chrome, "urls", { id: 99, url: "https://uncommitted.example/", title: "", last_visit_time: 0 });
    const before = fs.readFileSync(history);
    try {
      const sites = await siteVisits(s.chromeDir, "Default", { days: 90, limit: 200 });
      assert.deepEqual(
        sites.map((x) => [x.domain, x.visits]),
        [
          ["evil.net", 5],
          ["trello.com", 4],
          ["example.co.th", 2],
          ["evilco.th", 1],
          ["localhost", 1],
          ["mybank.co.th", 1],
        ],
      );
      const trello = sites.find((x) => x.domain === "trello.com");
      assert.ok(Math.abs(Date.parse(trello?.lastVisit ?? "") - (Date.now() - 0.5 * DAY)) < 60_000, trello?.lastVisit);
      assert.deepEqual((await siteVisits(s.chromeDir, "Default", { days: 90, limit: 2 })).map((x) => x.domain), ["evil.net", "trello.com"]);
      assert.deepEqual((await siteVisits(s.chromeDir, "Default", { days: 365, limit: 200 })).find((x) => x.domain === "example.org")?.visits, 2);
    } finally {
      chrome.exec("ROLLBACK");
      chrome.close();
    }
    assert.deepEqual(fs.readFileSync(history), before, "the source History is only read");
  } finally {
    s.cleanup();
  }
});

test("sites reads a History that the user's Chrome holds locked mid-write, and sees only committed visits", { skip: process.platform === "win32" && "the test holds History with the sqlite3 command, which Windows lacks" }, async () => {
  const s = scratch();
  try {
    const history = path.join(s.profile, "History");
    writeVisits(history, PAGES);
    const chrome = await lockLikeChrome(
      history,
      `INSERT INTO urls (id, url, title, last_visit_time) VALUES (99, 'https://uncommitted.example/', '', 0);
       INSERT INTO visits (id, url, visit_time) VALUES (999, 99, ${chromeTime(DAY)})`,
    );
    try {
      assert.match(chrome.probe(), /database is locked/);
      assert.ok(fs.statSync(`${history}-journal`).size > 0, "the open transaction left a hot journal");
      const sites = await siteVisits(s.chromeDir, "Default", { days: 90, limit: 200 });
      assert.deepEqual(
        sites.map((x) => [x.domain, x.visits]),
        [
          ["evil.net", 5],
          ["trello.com", 4],
          ["example.co.th", 2],
          ["evilco.th", 1],
          ["localhost", 1],
          ["mybank.co.th", 1],
        ],
      );
    } finally {
      await chrome.release();
    }
  } finally {
    s.cleanup();
  }
});

test("sites and profiles answer --json from the CLI", () => {
  const s = scratch();
  try {
    writeVisits(path.join(s.profile, "History"), PAGES);
    fs.mkdirSync(path.join(s.chromeDir, "Profile 2"));
    fs.mkdirSync(path.join(s.chromeDir, "Profile 10"));
    fs.mkdirSync(path.join(s.chromeDir, "System Profile"));
    const localState = { profile: { last_used: "Profile 2", info_cache: { Default: { name: "Personal" }, "Profile 2": { name: "work" } } } };
    fs.writeFileSync(path.join(s.chromeDir, "Local State"), JSON.stringify(localState));

    const sites = baton(["sites", "--from", "Default", "--days", "30", "--limit", "3", "--chrome-dir", s.chromeDir, "--json"]);
    assert.equal(sites.status, 0, sites.stderr);
    const body = sites.json();
    assert.deepEqual(body.map((/** @type {any} */ x) => Object.keys(x)), [["domain", "visits", "lastVisit"], ["domain", "visits", "lastVisit"], ["domain", "visits", "lastVisit"]]);
    assert.deepEqual(body.map((/** @type {any} */ x) => x.domain), ["evil.net", "trello.com", "example.co.th"]);

    const profiles = baton(["profiles", "--chrome-dir", s.chromeDir, "--json"]);
    assert.deepEqual(profiles.json(), [
      { dir: "Default", name: "Personal", lastUsed: false },
      { dir: "Profile 2", name: "work", lastUsed: true },
      { dir: "Profile 10", name: "Profile 10", lastUsed: false },
    ]);
    assert.deepEqual(listChromeProfiles(s.chromeDir).filter((x) => x.lastUsed).map((x) => x.dir), ["Profile 2"]);

    const missing = baton(["sites", "--from", "Profile 7", "--chrome-dir", s.chromeDir, "--json"]);
    assert.equal(missing.status, 2);
    assert.equal(missing.json().error.code, "import-refused");
    const bad = baton(["sites", "--days", "0", "--chrome-dir", s.chromeDir, "--json"]);
    assert.equal(bad.json().error.code, "usage");
  } finally {
    s.cleanup();
  }
});

// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { importProfile, parseDomains } from "../src/import.js";
import { searchBookmarks, searchHistory } from "../src/imported.js";
import { help } from "../src/run.js";
import { BOOKMARKS, scratch, writeHistory } from "./chrome-fixtures.js";

const DAY_US = 86_400_000_000;
const chromeNow = () => (Date.now() + 11644473600000) * 1000;

/** Imports the fixture history and bookmarks with --only trello.com. URL n was last visited n days ago; URL 2 is hidden. */
async function imported() {
  const s = scratch();
  writeHistory(path.join(s.profile, "History"), { lastVisit: (id) => chromeNow() - id * DAY_US });
  const db = new DatabaseSync(path.join(s.profile, "History"));
  db.exec("INSERT INTO urls (id, url, title, visit_count, last_visit_time, hidden) VALUES (9, 'https://trello.com/frame', 'Trello frame', 1, 0, 1)");
  db.close();
  fs.writeFileSync(path.join(s.profile, "Bookmarks"), JSON.stringify(BOOKMARKS));
  await importProfile(s.p, { chromeDir: s.chromeDir, fromProfile: "Default", filter: { kind: "only", domains: parseDomains("trello.com") } });
  return s;
}

test("history.search finds imported pages by every word in URL or title, newest first", async () => {
  const s = await imported();
  try {
    const all = await searchHistory(s.p.imported, "trello");
    assert.deepEqual(all.map((e) => e.url), ["https://trello.com/b/abc/board", "https://api.trello.com/1/cards"]);
    assert.deepEqual(Object.keys(all[0]).sort(), ["lastVisit", "title", "url", "visitCount"]);
    assert.equal(all[0].title, "Sprint board | Trello");
    assert.equal(all[1].visitCount, 2);
    assert.ok(Math.abs(Date.parse(all[0].lastVisit) - (Date.now() - 86_400_000)) < 60_000, all[0].lastVisit);
    assert.deepEqual((await searchHistory(s.p.imported, "SPRINT trello")).map((e) => e.title), ["Sprint board | Trello"]);
    assert.deepEqual(await searchHistory(s.p.imported, "sprint cards"), []);
    assert.deepEqual((await searchHistory(s.p.imported, "", { days: 1.5 })).map((e) => e.title), ["Sprint board | Trello"]);
    assert.deepEqual((await searchHistory(s.p.imported, "", { limit: 1 })).length, 1);
    assert.deepEqual(await searchHistory(s.p.imported, "secret"), [], "a filtered-out page must not be searchable");
    assert.deepEqual(await searchHistory(s.p.imported, "frame"), [], "hidden (subframe) URLs are not pages");
    await assert.rejects(searchHistory(s.p.imported, "x", { limit: 0 }), TypeError);
    await assert.rejects(searchHistory(s.p.imported, "x", { days: -1 }), TypeError);
  } finally {
    s.cleanup();
  }
});

test("bookmarks.search finds imported bookmarks by title, URL or folder", async () => {
  const s = await imported();
  try {
    assert.deepEqual(searchBookmarks(s.p.imported, "backoffice"), [{ title: "Backoffice", url: "https://backoffice.trello.com/admin", folder: "Bookmarks bar/Work" }]);
    assert.deepEqual(searchBookmarks(s.p.imported, "").map((b) => b.title), ["Board", "Backoffice"]);
    assert.deepEqual(searchBookmarks(s.p.imported, "work").map((b) => b.title), ["Backoffice"]);
    assert.deepEqual(searchBookmarks(s.p.imported, "", { limit: 1 }).map((b) => b.title), ["Board"]);
    assert.deepEqual(searchBookmarks(s.p.imported, "bank"), []);
  } finally {
    s.cleanup();
  }
});

test("search without an import says to ask the user to import", async () => {
  const s = scratch();
  try {
    await assert.rejects(searchHistory(s.p.imported, "x"), /no imported history.*baton import/);
    assert.throws(() => searchBookmarks(s.p.imported, "x"), /no imported bookmarks.*baton import/);
  } finally {
    s.cleanup();
  }
});

test('help("imported") documents both search functions', () => {
  assert.match(help("imported"), /history\.search\(query\?, \{ days\?, limit\? = 20 \}\) -> \[\{ url, title, lastVisit, visitCount \}\]/);
  assert.match(help("imported"), /bookmarks\.search\(query\?, \{ limit\? = 20 \}\) -> \[\{ title, url, folder \}\]/);
});

// @ts-check
// `baton sites`: which sites the user visits, so the app can offer them for import. Reads a private
// copy of the source profile's History (`sqliteBackup`), which works while the user's Chrome has it locked.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BatonError } from "./errors.js";
import { chromeProfileDir, sqliteBackup } from "./import.js";
import { CHROME_EPOCH_OFFSET_MS, loadSqlite } from "./imported.js";

/**
 * Public suffixes with two labels that people in the target markets meet. A host under one of them is
 * grouped by three labels (mybank.co.th), every other host by two (trello.com). This is not the full
 * Public Suffix List: a host under a suffix missing here groups one label too high.
 */
const TWO_LABEL_SUFFIXES = new Set([
  "co.th", "ac.th", "go.th", "or.th", "in.th", "mi.th", "net.th",
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
  "com.sg", "com.my", "com.hk", "com.cn", "co.kr", "co.in", "co.nz", "com.br",
]);

/** The domain a site's cookies and sign-in belong to: api.trello.com → trello.com, www.ktb.co.th → ktb.co.th. @param {string} host */
export function registrableDomain(host) {
  const h = host.toLowerCase().replace(/^\.+/, "").replace(/\.$/, "");
  if (h.startsWith("[") || /^[\d.]+$/.test(h) || !h.includes(".")) return h;
  const labels = h.split(".");
  const keep = TWO_LABEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/** @typedef {{ domain: string, visits: number, lastVisit: string }} SiteVisits */

/**
 * Visits per registrable domain in the last `days`, most visited first. Only http and https count.
 * @param {string} chromeDir @param {string} fromProfile @param {{ days: number, limit: number }} opts
 * @returns {Promise<SiteVisits[]>}
 */
export async function siteVisits(chromeDir, fromProfile, opts) {
  const history = path.join(chromeProfileDir(chromeDir, fromProfile), "History");
  if (!fs.existsSync(history)) throw new BatonError("not-found", `no History in ${path.dirname(history)}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "baton-sites-"));
  try {
    const copy = path.join(tmp, "History");
    await sqliteBackup(history, copy);
    const { DatabaseSync } = await loadSqlite();
    const db = new DatabaseSync(copy, { readOnly: true });
    let rows;
    try {
      const since = BigInt(Math.round(Date.now() - opts.days * 86_400_000 + CHROME_EPOCH_OFFSET_MS)) * 1000n;
      // Chrome's microsecond times exceed 2^53, which node:sqlite refuses to return as a number.
      rows = db
        .prepare("SELECT u.url AS url, count(*) AS n, max(v.visit_time) / 1000 AS ms FROM visits v JOIN urls u ON u.id = v.url WHERE v.visit_time >= ? GROUP BY u.id")
        .all(since);
    } finally {
      db.close();
    }
    /** @type {Map<string, { visits: number, ms: number }>} */
    const byDomain = new Map();
    for (const r of rows) {
      let u;
      try {
        u = new URL(String(r.url));
      } catch {
        continue;
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      const domain = registrableDomain(u.hostname);
      const seen = byDomain.get(domain) ?? { visits: 0, ms: 0 };
      byDomain.set(domain, { visits: seen.visits + Number(r.n), ms: Math.max(seen.ms, Number(r.ms)) });
    }
    return [...byDomain]
      .sort(([da, a], [db, b]) => b.visits - a.visits || b.ms - a.ms || da.localeCompare(db))
      .slice(0, opts.limit)
      .map(([domain, s]) => ({ domain, visits: s.visits, lastVisit: new Date(s.ms - CHROME_EPOCH_OFFSET_MS).toISOString() }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

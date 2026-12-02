import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultExcluded, isLikelySensitive, sensitiveReason } from "../ui/lib/sites.js";

test("banks, mail and password managers are pre-checked", () => {
  for (const d of ["kasikornbank.com", "scb.co.th", "mail.google.com", "gmail.com", "outlook.com", "1password.com", "bitwarden.com", "paypal.com", "krungsri.com"]) {
    assert.ok(isLikelySensitive(d), d);
  }
});

test("ordinary work sites are not pre-checked", () => {
  for (const d of ["trello.com", "github.com", "atlassian.com", "google.com", "scbx.example.org", "pantip.com"]) {
    assert.equal(isLikelySensitive(d), false, d);
  }
});

test("matching ignores case", () => {
  assert.ok(isLikelySensitive("BangkokBank.com"));
});

test("defaultExcluded keeps only the sensitive domains of the list", () => {
  const sites = [{ domain: "trello.com" }, { domain: "bangkokbank.com" }, { domain: "proton.me" }];
  assert.deepEqual([...defaultExcluded(sites)].sort(), ["bangkokbank.com", "proton.me"]);
});

test("each pre-checked site says why", () => {
  assert.equal(sensitiveReason("kasikornbank.com"), "Bank");
  assert.equal(sensitiveReason("scb.co.th"), "Bank");
  assert.equal(sensitiveReason("mail.google.com"), "Mail");
  assert.equal(sensitiveReason("outlook.com"), "Mail");
  assert.equal(sensitiveReason("1password.com"), "Passwords");
  assert.equal(sensitiveReason("paypal.com"), "Payments");
  assert.equal(sensitiveReason("trello.com"), null);
});

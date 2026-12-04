// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { doctor } from "../src/doctor.js";
import { platform } from "../src/platform/index.js";
import { paths } from "../src/store.js";
import { tempDir } from "./tmp.js";
import { Term } from "../src/ui.js";
import { doctorView } from "../src/views.js";

const V10 = Buffer.from("v10cipher");
const V11 = Buffer.from("v11cipher");

/** @param {[string, Buffer][] | string} cookiesFile */
async function signIns(cookiesFile) {
  const dir = tempDir("baton-doctor-");
  const p = paths(path.join(dir, "baton"));
  const cookies = path.join(p.userData, "Default", ...platform.cookiesFile);
  fs.mkdirSync(path.dirname(cookies), { recursive: true });
  if (typeof cookiesFile === "string") fs.writeFileSync(cookies, cookiesFile);
  else {
    const db = new DatabaseSync(cookies);
    db.exec("CREATE TABLE cookies (host_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL)");
    const insert = db.prepare("INSERT INTO cookies VALUES (?, ?, '', ?)");
    cookiesFile.forEach(([host, value], i) => insert.run(host, `c${i}`, value));
    db.close();
  }
  let text = "";
  const view = doctorView(new Term({ isTTY: true, columns: 200, write: (s) => (text += s) }, { NO_COLOR: "1" }), "0.0.0");
  const r = await doctor({ home: path.join(dir, "home"), p, applications: [], chromeApp: path.join(dir, "Chrome.app"), chromeDir: path.join(dir, "Chrome") }, { fix: false, report: view.report });
  view.done(r);
  const check = r.checks.find((c) => c.id === "sign-ins");
  assert.ok(check);
  return { check, text };
}

test("doctor names the sites whose cookies the agent Chrome deletes, and the import that brings each back", { skip: !platform.signIns.copied && "only macOS's Chrome leaves cookies under a second key; Windows import never copies cookies" }, async () => {
  /** @type {[string, Buffer][]} */
  const rows = [
    [".trello.com", V11], ["trello.com", V11], ["www.linkedin.com", V11], [".linkedin.com", V11], ["access.line.me", V11],
    ["shop-uat-beta.example-dev.test", V11], [".twitter.com", V11], ["WWW.EXAMPLE.CO.TH.", V11],
    ["localhost", V11], ["app.localhost", V11], ["127.0.0.1", V11], ["[::1]", V11], ["", V11], ["x.com && rm -rf ~", V11],
    [".github.com", V10], [".example.com", Buffer.alloc(0)],
  ];
  const { check, text } = await signIns(rows);
  assert.equal(check.status, "fail");
  assert.ok(check.status === "fail");
  const sites = "example-dev.test,example.co.th,line.me,linkedin.com,trello.com,twitter.com";
  assert.equal(check.command, `baton stop && baton import --only ${sites}`);
  assert.match(check.detail, /^14 cookies in the agent browser use a key /);
  assert.equal(check.fix, "Quit the agent Chrome and import those sites again");
  assert.doesNotMatch(`${check.detail} ${check.fix}`, /update baton/);
  assert.match(check.detail, /If they come back after an import, .*run baton update$/);
  assert.match(text, /✘  Sign-ins +14 cookies the agent Chrome will delete\n/);
  assert.ok(text.includes(`↳ Quit the agent Chrome and import those sites again\n  baton stop && baton import --only ${sites}\n`), "too long under the arrow, the command moves left to stay on one line");
});

test("doctor counts one cookie in the singular and imports its one site", { skip: !platform.signIns.copied && "only macOS's Chrome leaves cookies under a second key; Windows import never copies cookies" }, async () => {
  const { check } = await signIns([["mail.google.com", V11], ["accounts.google.com", V10]]);
  assert.ok(check.status === "fail");
  assert.match(check.detail, /^1 cookie in the agent browser uses a key /);
  assert.equal(check.command, "baton stop && baton import --only google.com");
});

test("doctor says to sign in again in the agent browser when only local addresses lost cookies, since import cannot name them", { skip: !platform.signIns.copied && "only macOS's Chrome leaves cookies under a second key; Windows import never copies cookies" }, async () => {
  const { check, text } = await signIns([["localhost", V11], ["127.0.0.1", V11]]);
  assert.ok(check.status === "fail");
  assert.match(check.detail, /^2 cookies in the agent browser use a key /);
  assert.equal(check.command, null);
  assert.equal(check.fix, "Sign in to those sites again in the agent browser");
  assert.match(text, /↳ Sign in to those sites again in the agent browser\n\n/, "no command to run under it");
});

test("doctor keeps its message for a Cookies file that is not a database", async () => {
  const { check } = await signIns("not a database");
  assert.ok(check.status === "fail");
  assert.match(check.detail, /^The agent browser's cookies cannot be read \(file is not a database in .*Cookies\), so the agent Chrome starts with none$/);
  assert.equal(check.fix, "Run baton stop, then baton import again for the sites you need");
  assert.equal(check.command, `baton stop${platform.then}baton import --only github.com`);
});

test("doctor leaves sign-ins off when every cookie is readable, and on Windows passes them as made in the agent's window", async () => {
  const { check } = await signIns([[".github.com", V10], [".example.com", Buffer.alloc(0)]]);
  const { signIns: can } = platform;
  assert.deepEqual(
    check,
    can.copied
      ? { id: "sign-ins", status: "off", detail: `The agent browser has none of your sign-ins; copy a site's sign-in yourself in ${platform.terminal}, not through an agent`, command: "baton import --only github.com" }
      : { id: "sign-ins", status: "pass", detail: `${can.why}. ${can.instead}` },
  );
});

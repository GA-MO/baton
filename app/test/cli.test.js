import { test } from "node:test";
import assert from "node:assert/strict";
import { CliError, errorKind, liveEndpoint } from "../ui/lib/cli.js";

const CHROME = "/Users/ann/Library/Application Support/Google/Chrome";

test("a denied read under Chrome's folder needs Full Disk Access", () => {
  assert.equal(errorKind(`EPERM: operation not permitted, scandir '${CHROME}'`), "needs-full-disk-access");
  assert.equal(errorKind(`EACCES: permission denied, open '${CHROME}/Default/Cookies'`), "needs-full-disk-access");
  assert.equal(new CliError("error", `EPERM: operation not permitted, scandir '${CHROME}'`).kind, "needs-full-disk-access");
});

test("other failures stay generic", () => {
  assert.equal(errorKind("EPERM: operation not permitted, open '/Users/ann/.baton/state.json'"), "generic");
  assert.equal(errorKind(`EPERM: operation not permitted, scandir '${CHROME} Beta'`), "generic");
  assert.equal(errorKind(`ENOENT: no such file or directory, scandir '${CHROME}'`), "generic");
  assert.equal(new CliError("error", "Chrome is running").kind, "generic");
});

test("the live line becomes the socket URL on 127.0.0.1, or the CLI's error", () => {
  const token = "ab".repeat(32);
  assert.equal(liveEndpoint(JSON.stringify({ port: 49731, token })), `ws://127.0.0.1:49731/?token=${token}`);
  assert.throws(() => liveEndpoint(JSON.stringify({ error: { code: "not-found", message: "no open page" } })), (e) => e.code === "not-found" && e.message === "no open page");
  assert.throws(() => liveEndpoint(JSON.stringify({ port: "49731", token })), CliError);
  assert.throws(() => liveEndpoint(JSON.stringify({ port: 49731, token: "x/../y" })), CliError, "a token that would change the URL");
  assert.throws(() => liveEndpoint("starting…"), CliError);
});

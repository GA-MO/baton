// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { test } from "node:test";
import { replaceLink } from "../src/install.js";
import { shCommand } from "../src/platform/darwin.js";
import { cmdCommand, commandLineArg, plainCommand, win32 } from "../src/platform/win32.js";
import { tempDir } from "./tmp.js";

/** How CommandLineToArgvW splits a command line, after the rules Microsoft documents for it. @param {string} line */
function argv(line) {
  const args = [];
  let arg = "";
  let quoted = false;
  let any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      let n = 0;
      while (line[i] === "\\") (n++, i++);
      if (line[i] === '"') {
        arg += "\\".repeat(Math.floor(n / 2));
        if (n % 2) arg += '"';
        else quoted = !quoted;
      } else (arg += "\\".repeat(n)), i--;
      any = true;
    } else if (c === '"') (quoted = !quoted), (any = true);
    else if (/\s/.test(c) && !quoted) {
      if (any) args.push(arg);
      (arg = ""), (any = false);
    } else (arg += c), (any = true);
  }
  if (any) args.push(arg);
  return args;
}

test("an argument Start-Process passes to Chrome or Node reads back as itself", () => {
  const args = ["plain", "--user-data-dir=C:\\Users\\Jo Doe\\AppData\\Local\\Baton\\user-data", "C:\\a b\\", 'say "hi"', "", 'a\\\\"b', "C:\\Users\\ธวัชชัย\\x y", "9333"];
  assert.deepEqual(argv(args.map(commandLineArg).join(" ")), args);
});

test("a Windows command line reads as the executable and its arguments with the quotes taken out", () => {
  const exe = "C:\\Program Files\\App\\app.exe";
  assert.equal(plainCommand(exe, `"${exe}" --type=renderer --user-data-dir="C:\\Users\\Jo Doe\\Baton\\user-data" --flag`), `${exe} --type=renderer --user-data-dir=C:\\Users\\Jo Doe\\Baton\\user-data --flag`);
  assert.equal(plainCommand(exe, "app.exe --a"), `${exe} --a`);
  assert.equal(plainCommand(exe, `"${exe}"`), exe);
});

test("baton.cmd names node and baton.js from its own folder, so a Thai user name never passes through cmd's code page", () => {
  const home = "C:\\Users\\ธวัชชัย";
  const text = cmdCommand(`${home}\\.local\\share\\baton\\current\\node\\node.exe`, `${home}\\.local\\share\\baton\\current\\bin\\baton.js`, "# mark", `${home}\\.local\\bin`);
  assert.equal(text, '@echo off\r\nrem # mark\r\n"%~dp0..\\share\\baton\\current\\node\\node.exe" "%~dp0..\\share\\baton\\current\\bin\\baton.js" %*\r\n');
  assert.ok(!/[^\x00-\x7f]/.test(text), "nothing outside ASCII");
  assert.match(cmdCommand("D:\\100%\\node.exe", "D:\\b.js", "m", "C:\\bin"), /"D:\\100%%\\node\.exe" "D:\\b\.js" %\*/, "another drive stays absolute, with % doubled");
});

test("the sh command passes a path with a quote in it through as one word", () => {
  assert.equal(shCommand("/opt/it's/node", "/b.js", "# m"), `#!/bin/sh\n# m\nexec '/opt/it'\\''s/node' '/b.js' "$@"\n`);
});

test("replaceLink puts a new link where an old one was, also where the system refuses a rename onto a folder link", () => {
  const dir = tempDir("baton-links-");
  const [a, b] = ["a", "b"].map((n) => (fs.mkdirSync(path.join(dir, n)), path.join(dir, n)));
  const current = path.join(dir, "current");
  fs.symlinkSync(a, current, "junction");
  const tmp = path.join(dir, "current.tmp");
  fs.symlinkSync(b, tmp, "junction");
  replaceLink(tmp, current);
  assert.equal(fs.realpathSync(current), fs.realpathSync(b));
  assert.equal(fs.existsSync(tmp), false);
  assert.ok(fs.existsSync(a), "the old target stays");
});

test("Windows' copy of a database Chrome holds with an exclusive lock fails as locked, so import copies the file instead", async () => {
  const dir = tempDir("baton-exclusive-");
  const file = path.join(dir, "History");
  const chrome = new DatabaseSync(file);
  try {
    chrome.exec("CREATE TABLE urls (url TEXT); INSERT INTO urls VALUES ('https://example.com/');");
    chrome.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    await assert.rejects(win32.backupDatabase(file, path.join(dir, "copy"), true), /database is locked/);
  } finally {
    chrome.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

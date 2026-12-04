// @ts-check
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tempDir } from "./tmp.js";

const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));

/** Runs the real CLI against a throwaway BATON_HOME. @param {string[]} args @param {Record<string, string>} [env] */
export function baton(args, env = {}) {
  const home = env.BATON_HOME ?? tempDir("baton-cli-");
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, BATON_PORT: "9399", BATON_NOTIFY: "off", GROK_HOME: "", ...env, BATON_HOME: home } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: () => JSON.parse(r.stdout) };
}

// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicKeyText, signUpdate } from "../src/signature.js";
import { tempDir } from "./tmp.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

export function testKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyId = randomBytes(8);
  const pubkey = publicKeyText({ keyId, publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32) });
  return { sign: { keyId, privateKey }, pubkey };
}

/** @param {string} version */
export function nodeDist(version) {
  const dir = fs.realpathSync(tempDir("baton-node-dist-"));
  const top = `node-v${version}-darwin-arm64`;
  const name = `${top}.tar.gz`;
  fs.mkdirSync(path.join(dir, "src", top, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", top, "bin", "node"), `#!/bin/sh\nexec '${fs.realpathSync(process.execPath)}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "src", top, "LICENSE"), "test\n");
  fs.mkdirSync(path.join(dir, `v${version}`));
  const archive = path.join(dir, `v${version}`, name);
  const r = spawnSync("tar", ["--no-mac-metadata", "-czf", archive, "-C", path.join(dir, "src"), top], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  assert.equal(r.status, 0, String(r.stderr));
  const bytes = fs.readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const shasums = `${"0".repeat(64)}  node-v${version}-linux-x64.tar.gz\n${sha256}  ${name}\n`;
  fs.writeFileSync(path.join(dir, `v${version}`, "SHASUMS256.txt"), shasums);
  return { version, sha256, dist: dir, files: new Map([[`/v${version}/${name}`, bytes], [`/v${version}/SHASUMS256.txt`, Buffer.from(shasums)]]) };
}

/**
 * @param {string} pubkey
 */
export function installScript(pubkey) {
  const text = fs.readFileSync(path.join(ROOT, "install.sh"), "utf8");
  const shipped = fs.readFileSync(path.join(ROOT, "updater.pub"), "utf8").trim();
  assert.ok(text.includes(`UPDATER_PUB="${shipped}"`), "install.sh trusts the key in updater.pub");
  const file = path.join(fs.realpathSync(tempDir("baton-install-sh-")), "install.sh");
  fs.writeFileSync(file, text.replace(`UPDATER_PUB="${shipped}"`, `UPDATER_PUB="${pubkey}"`));
  return file;
}

/**
 * @param {string} version @param {{ key: ReturnType<typeof testKey>, node: { version: string, sha256: string }, signWith?: ReturnType<typeof testKey>, signAs?: { file: string, version: string } }} opts
 */
export function cliArchive(version, { key, node, signWith = key, signAs = { file: "baton-cli.tar.gz", version } }) {
  const updaterPubkey = key.pubkey;
  const dir = fs.realpathSync(tempDir("baton-cli-"));
  const pkg = path.join(dir, "baton");
  fs.mkdirSync(pkg);
  for (const name of ["bin", "src", "skill"]) fs.cpSync(path.join(ROOT, name), path.join(pkg, name), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ ...manifest, version, nodeRuntime: node }, null, 2));
  fs.writeFileSync(path.join(pkg, "updater.pub"), `${updaterPubkey}\n`);
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(pkg, "node_modules"));
  const archive = path.join(dir, "baton-cli.tar.gz");
  const r = spawnSync("tar", ["--no-mac-metadata", "-czf", archive, "-C", dir, "baton"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  assert.equal(r.status, 0, String(r.stderr));
  fs.writeFileSync(`${archive}.sig`, signUpdate(fs.readFileSync(archive), signWith.sign, signAs));
  return archive;
}

export async function releaseServer() {
  /** @type {Map<string, Buffer | string>} */
  const files = new Map();
  /** @type {string[]} */
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers["user-agent"]}`);
    const body = files.get(req.url ?? "");
    if (body === undefined) res.writeHead(404).end("not found");
    else res.writeHead(200).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    latestUrl: `${url}/latest.json`,
    nodeDist: `${url}/node`,
    requests,
    files,
    /** @param {ReturnType<typeof nodeDist>} node */
    serveNode(node) {
      for (const [p, bytes] of node.files) files.set(`/node${p}`, bytes);
    },
    /**
     * @param {string} version @param {string} archive @param {{ sign: import("../src/signature.js").SignKey }} key
     * @param {{ signAs?: { file: string, version: string }, bytes?: (b: Buffer) => Buffer }} [opts]
     */
    publish(version, archive, key, { signAs, bytes } = {}) {
      const original = fs.readFileSync(archive);
      const signature = signUpdate(original, key.sign, signAs ?? { file: "baton-cli.tar.gz", version });
      files.set(`/download/v${version}/baton-cli.tar.gz`, bytes ? bytes(original) : original);
      const latest = { version, pub_date: new Date().toISOString(), cli: { signature, url: `${url}/download/v${version}/baton-cli.tar.gz` } };
      files.set("/latest.json", JSON.stringify(latest));
      return latest;
    },
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

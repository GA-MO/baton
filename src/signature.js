// @ts-check
// minisign signatures: Ed25519 over the BLAKE2b-512 hash of the file,
// with the file name and version in the signed trusted comment.
import { createHash, createPublicKey, sign, verify } from "node:crypto";

export class KeyError extends Error {}

/** @typedef {{ keyId: Buffer, publicKey: Buffer }} VerifyKey */
/** @typedef {{ keyId: Buffer, privateKey: import("node:crypto").KeyObject }} SignKey */

/** minisign prints the key id as one little-endian 64-bit number. @param {Buffer} keyId */
export const keyIdHex = (keyId) => Buffer.from(keyId).reverse().toString("hex").toUpperCase();

/** The text updater.pub holds: base64 of a minisign public key file. @param {VerifyKey} key */
export function publicKeyText(key) {
  const line = Buffer.concat([Buffer.from("Ed"), key.keyId, key.publicKey]).toString("base64");
  return Buffer.from(`untrusted comment: minisign public key ${keyIdHex(key.keyId)}\n${line}\n`).toString("base64");
}

/** @param {unknown} text @returns {VerifyKey} */
export function parsePublicKey(text) {
  if (typeof text !== "string") throw new KeyError("The updater public key is not a base64 minisign public key.");
  const lines = Buffer.from(text, "base64").toString("utf8").split("\n");
  const bin = Buffer.from(lines[1] ?? "", "base64");
  if (!lines[0]?.startsWith("untrusted comment: ") || bin.length !== 42 || bin.subarray(0, 2).toString() !== "Ed") {
    throw new KeyError("The updater public key is not a base64 minisign public key.");
  }
  return { keyId: bin.subarray(2, 10), publicKey: bin.subarray(10) };
}

const blake2b = (/** @type {Buffer} */ bytes) => createHash("blake2b512").update(bytes).digest();

/**
 * The text a `.sig` file holds: base64 of a prehashed minisign signature.
 * @param {Buffer} bytes @param {SignKey} key @param {{ file: string, version: string, timestamp?: number }} meta
 */
export function signUpdate(bytes, key, { file, version, timestamp = Math.floor(Date.now() / 1000) }) {
  if (/[\t\n\r]/.test(file + version)) throw new KeyError("The file name and version go in a one-line, tab-separated comment, so they cannot hold tabs or line breaks.");
  const signature = sign(null, blake2b(bytes), key.privateKey);
  const trusted = `timestamp:${timestamp}\tfile:${file}\tversion:${version}`;
  const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), key.privateKey);
  const text = [
    `untrusted comment: signature from Baton's updater key ${keyIdHex(key.keyId)}`,
    Buffer.concat([Buffer.from("ED"), key.keyId, signature]).toString("base64"),
    `trusted comment: ${trusted}`,
    global.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
}

/** @param {Buffer} bytes @param {string} sigText @param {VerifyKey} key */
export function verifyUpdate(bytes, sigText, key) {
  const lines = Buffer.from(sigText, "base64").toString("utf8").split("\n");
  const bin = Buffer.from(lines[1] ?? "", "base64");
  const global = Buffer.from(lines[3] ?? "", "base64");
  if (bin.length !== 74 || global.length !== 64 || !lines[2]?.startsWith("trusted comment: ")) throw new KeyError("The signature is not a minisign signature.");
  const prehashed = { Ed: false, ED: true }[bin.subarray(0, 2).toString()];
  if (prehashed === undefined) throw new KeyError("The signature uses an unknown minisign algorithm.");
  if (!bin.subarray(2, 10).equals(key.keyId)) throw new KeyError(`The signature is from key ${keyIdHex(bin.subarray(2, 10))}, not ${keyIdHex(key.keyId)}.`);
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.publicKey]), format: "der", type: "spki" });
  const signature = bin.subarray(10);
  const trusted = lines[2].slice("trusted comment: ".length);
  if (!verify(null, prehashed ? blake2b(bytes) : bytes, publicKey, signature)) throw new KeyError("The signature does not match the file.");
  if (!verify(null, Buffer.concat([signature, Buffer.from(trusted)]), publicKey, global)) throw new KeyError("The signature's trusted comment was changed.");
  return trusted;
}

/** @param {string} trusted */
export function signedFor(trusted) {
  const field = (/** @type {string} */ name) => new RegExp(`(?:^|\\t)${name}:([^\\t]*)`).exec(trusted)?.[1] ?? null;
  return { file: field("file"), version: field("version") };
}

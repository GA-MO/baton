// @ts-check
// `baton mcp`: Baton as a stdio MCP server, for Claude Desktop and Cowork, which have no shell. The
// protocol is newline-delimited JSON-RPC 2.0 and small enough to speak directly, so Baton takes no SDK.
//
// Each `run` call starts `baton run --files <dir>` as a child process: the script gets exactly the
// CLI's runtime, its console output never mixes with the protocol on stdout, and a crash ends one run,
// not the server. Claude Desktop gives a local tool call 60 s (the MCP SDK default; Desktop sets no
// other timeout unless an admin sets mcp.toolTimeoutSec), so a call answers within REPLY_MS. A script
// still running then, such as one waiting in requestHelp, keeps running, and `wait` collects it.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { guideTopic, mcpGuide } from "./guide.js";
import { leaseHolder, listSpaces } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {{ type: "text", text: string } | { type: "image", data: string, mimeType: string }} Content */
/** @typedef {{ content: Content[], isError?: boolean }} ToolResult */
/**
 * One script started by `run`. `stdout` holds output no reply has returned yet; `shown` names the images
 * already returned.
 * @typedef {{ id: string, pid: number, startedAt: number, stdout: string[], stderr: string[], exited: Promise<number | null>, shown: Set<string> }} Job
 */

const BIN = fileURLToPath(new URL("../bin/baton.js", import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** Under Claude Desktop's 60 s tool-call timeout, with room for the reply to travel. */
const REPLY_MS = Number(process.env.BATON_MCP_REPLY_MS) || 45_000;
const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 30 * 60_000;
const MAX_OUTPUT = 80_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES = 4;

const EXIT_MEANING = /** @type {Record<number, string>} */ ({
  0: "success",
  1: "script error",
  2: "usage error",
  3: "browser unavailable",
  4: "the task space is in use by another run",
  5: "hard stop: the user took the task space over or stopped it, or a help request timed out",
});

export const TOOLS = [
  {
    name: "run",
    title: "Run a Baton script",
    description:
      "Run one JavaScript script against the user's local agent Chrome, with the Baton globals (taskSpace, listTaskSpaces, takeOverTaskSpace, history, bookmarks, help). Returns what the script prints with console.log, the exit code and its meaning, and any image it saved. Read the guide with help first.",
    inputSchema: {
      type: "object",
      properties: {
        script: { type: "string", description: "The body of an async function. Print results with console.log." },
        timeout: {
          type: "integer",
          minimum: 1000,
          maximum: MAX_TIMEOUT,
          description: `The script's time limit in ms (default ${DEFAULT_TIMEOUT}). The call returns within ${REPLY_MS / 1000} s; a script still running then goes on, and wait collects it.`,
        },
      },
      required: ["script"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: "wait",
    title: "Wait for a running Baton script",
    description: "Keep waiting for a script that run reported as still running, for example while the user answers a requestHelp. Returns its new output, and its result once it ends.",
    inputSchema: {
      type: "object",
      properties: { run: { type: "string", description: 'The run id from the run result, such as "r3".' } },
      required: ["run"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "help",
    title: "Baton guide",
    description: "The Baton guide: how to drive the browser, the safety rules, and the API. No topic returns the whole guide; a topic returns one section (such as the-user or safety) or an API reference (page, space, selectors).",
    inputSchema: { type: "object", properties: { topic: { type: "string" } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

/** Serves MCP on stdin and stdout until stdin closes. @param {Paths} p */
export async function serveMcp(p) {
  const files = path.join(p.home, "files");
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  /** @type {Map<string, import("node:child_process").ChildProcess>} */
  const children = new Map();
  let next = 0;
  const send = (/** @type {object} */ msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

  /** @param {string} script @param {number} timeoutMs @returns {Job} */
  function start(script, timeoutMs) {
    const id = `r${++next}`;
    const child = spawn(process.execPath, [BIN, "run", "--timeout", String(timeoutMs), "--files", files], { stdio: ["pipe", "pipe", "pipe"] });
    /** @type {Job} */
    const job = {
      id,
      pid: child.pid ?? 0,
      startedAt: Date.now(),
      stdout: [],
      stderr: [],
      exited: new Promise((resolve) => child.on("close", (code) => resolve(code))),
      shown: new Set(),
    };
    child.stdout.setEncoding("utf8").on("data", (d) => job.stdout.push(d));
    child.stderr.setEncoding("utf8").on("data", (d) => job.stderr.push(d));
    child.stdin.on("error", () => {});
    child.stdin.end(script);
    jobs.set(id, job);
    children.set(id, child);
    job.exited.then(() => children.delete(id));
    return job;
  }

  /** Waits up to REPLY_MS for `job`, then reports its new output and either its end or that it still runs. @param {Job} job @returns {Promise<ToolResult>} */
  async function reply(job) {
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const ended = await Promise.race([job.exited.then(() => true), new Promise((r) => (timer = setTimeout(() => r(false), REPLY_MS)))]);
    clearTimeout(timer);
    const out = clip(job.stdout.splice(0).join(""));
    const images = newImages(files, job);
    if (!ended) {
      const waiting = helpReasons(p, job.pid);
      const why = waiting.length ? `; it waits for the user in ${waiting.join(", ")}` : "";
      const note = `[baton] run ${job.id} is still running after ${Math.round((Date.now() - job.startedAt) / 1000)} s${why}. Call wait with {"run":"${job.id}"} to keep waiting, and do not start another run in that task space meanwhile.`;
      return { content: [{ type: "text", text: out ? `${out}\n${note}` : note }, ...images] };
    }
    jobs.delete(job.id);
    const code = await job.exited;
    const err = job.stderr.join("").trim();
    const status = code === null ? "[baton] the script was killed" : `[baton] exit ${code} (${EXIT_MEANING[code] ?? "error"})`;
    const text = [out || (code === 0 ? "[baton] the script printed nothing" : ""), status, err].filter(Boolean).join("\n");
    return { content: [{ type: "text", text }, ...images], isError: code !== 0 };
  }

  /** @param {string} name @param {Record<string, unknown>} args @returns {Promise<ToolResult>} */
  async function call(name, args) {
    if (name === "help") {
      const topic = args.topic === undefined ? undefined : String(args.topic);
      return { content: [{ type: "text", text: guideTopic(topic) }] };
    }
    if (name === "run") {
      const { script, timeout = DEFAULT_TIMEOUT } = args;
      if (typeof script !== "string" || !script.trim()) return toolError("run needs a script");
      if (!Number.isInteger(timeout) || /** @type {number} */ (timeout) < 1000 || /** @type {number} */ (timeout) > MAX_TIMEOUT)
        return toolError(`timeout is a whole number of ms from 1000 to ${MAX_TIMEOUT}`);
      return reply(start(script, /** @type {number} */ (timeout)));
    }
    const job = jobs.get(String(args.run));
    if (!job) return toolError(`no running script ${JSON.stringify(args.run)}: its result was already returned, or Baton's server restarted`);
    return reply(job);
  }

  /** @param {any} msg */
  async function handle(msg) {
    const { id, method, params } = msg ?? {};
    if (id === undefined || id === null) return; // notifications: initialized, cancelled; nothing to answer
    try {
      if (method === "initialize") {
        const asked = params?.protocolVersion;
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: {} },
            serverInfo: { name: "baton", title: "Baton", version: VERSION },
            instructions: mcpGuide().instructions,
          },
        });
      }
      if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
      if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      if (method === "tools/call") {
        const name = params?.name;
        if (!TOOLS.some((t) => t.name === name)) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${name}` } });
        return send({ jsonrpc: "2.0", id, result: await call(name, params?.arguments ?? {}) });
      }
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
    } catch (e) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }

  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    handle(msg);
  });
  await new Promise((resolve) => lines.on("close", resolve));
  // The client is gone, so nobody can collect these scripts' results.
  for (const child of children.values()) child.kill("SIGTERM");
}

/** @param {string} message @returns {ToolResult} */
const toolError = (message) => ({ content: [{ type: "text", text: message }], isError: true });

/** @param {string} out */
function clip(out) {
  if (out.length <= MAX_OUTPUT) return out.replace(/\n$/, "");
  return `${out.slice(0, MAX_OUTPUT)}\n[baton] output cut at ${MAX_OUTPUT} characters; print less`;
}

/** "task space 7: \"reason\"" for each space this run holds while a requestHelp waits. @param {Paths} p @param {number} pid */
function helpReasons(p, pid) {
  if (!fs.existsSync(p.spaces)) return [];
  return listSpaces(p)
    .filter((r) => r.helpReason && leaseHolder(p, r.id) === pid)
    .map((r) => `task space ${r.id}: ${JSON.stringify(r.helpReason)}`);
}

/** PNG and JPEG files the job wrote in the files folder that no reply has returned yet. @param {string} dir @param {Job} job @returns {Content[]} */
function newImages(dir, job) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const found = names
    .filter((n) => /\.(png|jpe?g)$/i.test(n) && !job.shown.has(n))
    .map((n) => ({ n, st: fs.statSync(path.join(dir, n)) }))
    .filter(({ st }) => st.isFile() && st.mtimeMs >= job.startedAt && st.size <= MAX_IMAGE_BYTES)
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
    .slice(0, MAX_IMAGES);
  return found.map(({ n }) => {
    job.shown.add(n);
    return { type: "image", data: fs.readFileSync(path.join(dir, n)).toString("base64"), mimeType: /\.png$/i.test(n) ? "image/png" : "image/jpeg" };
  });
}

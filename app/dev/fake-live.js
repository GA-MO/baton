// `space <id> live` for fake-baton.js: the live protocol of
// docs/design/app-contract.md ("Phase 3") over a WebSocket on 127.0.0.1,
// without a dependency, so the window's live view can be developed without
// Chrome. It streams the space's still preview image as its only frame,
// follows the control file in the fake state, refuses input unless the user
// drives, answers a right click with Baton's context menu, and logs input to
// BATON_FAKE_LOG.

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** One server-to-client WebSocket frame (unmasked, unfragmented). */
function encode(opcode, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) {
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, payload]);
}

/** Splits client frames (always masked) off the front of `buf`; returns the rest. */
function decode(buf, onFrame) {
  while (buf.length >= 2) {
    const opcode = buf[0] & 15;
    let n = buf[1] & 127;
    let at = 2;
    if (n === 126) [n, at] = [buf.readUInt16BE(2), 4];
    else if (n === 127) [n, at] = [Number(buf.readBigUInt64BE(2)), 10];
    if (buf.length < at + 4 + n) break;
    const mask = buf.subarray(at, at + 4);
    const data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
    for (let i = 0; i < n; i++) data[i] ^= mask[i % 4];
    onFrame(opcode, data);
    buf = buf.subarray(at + 4 + n);
  }
  return buf;
}

/**
 * @param {{ id: number, read: () => { control: string | null, helpReason: string | null, pages: object[] } | null,
 *   image: () => Buffer, log: string | undefined }} space
 */
export function serveLive(space) {
  const token = randomBytes(32).toString("hex");
  let client = null;
  let streaming = false;
  let last = space.read();
  const log = (line) => space.log && appendFileSync(space.log, `${Date.now()} live ${space.id} ${line}\n`);

  const server = createServer((_, res) => res.writeHead(426).end());
  const send = (msg) => client?.write(encode(1, Buffer.from(JSON.stringify(msg))));
  const state = (s) => ({ type: "state", control: s.control, helpReason: s.helpReason, agentAttached: s.control !== "user" });
  const page = (navigated) => ({ type: "page", targetId: last.pages[0].targetId, label: last.pages[0].label, url: last.pages[0].url, title: last.pages[0].title, navigated });

  function frame() {
    const meta = Buffer.from(JSON.stringify({ format: "jpeg", width: 960, height: 600, cssWidth: 960, cssHeight: 600, targetId: last.pages[0].targetId, sharp: true }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(meta.length);
    client?.write(encode(2, Buffer.concat([len, meta, space.image()])));
  }

  function onMessage(msg) {
    if (msg.type === "stream") {
      streaming = msg.on;
      if (streaming) frame();
      return log(`stream ${msg.on}`);
    }
    if (msg.type === "view" || msg.type === "follow") return log(`${msg.type} ${JSON.stringify(msg)}`);
    const starts = (msg.type === "mouse" && msg.event === "mousePressed") || (msg.type === "key" && (msg.event === "keyDown" || msg.event === "rawKeyDown"));
    if (last.control !== "user") {
      if (starts) send({ type: "refused", reason: last.control === "stopped" ? "stopped" : "agent" });
      return;
    }
    // Never log typed text, as the real live process never records it.
    log(`${msg.type} ${msg.event ?? ""} ${msg.type === "mouse" ? `${msg.x},${msg.y} ${msg.button}` : ""}`);
    if (msg.type === "mouse" && msg.event === "mousePressed" && msg.button === "right") send({ type: "contextmenu", x: msg.x, y: msg.y, link: null, selection: "" });
  }

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const { port } = server.address();
    if (url.searchParams.get("token") !== token || req.headers.host !== `127.0.0.1:${port}`) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    if (client) client.end(encode(8, Buffer.from([0x0f, 0xa0])));
    client = socket;
    streaming = false;
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = decode(Buffer.concat([pending, chunk]), (opcode, data) => {
        if (opcode === 8) return socket.end(encode(8, Buffer.alloc(0)));
        if (opcode !== 1) return;
        try {
          onMessage(JSON.parse(data.toString("utf8")));
        } catch {}
      });
    });
    socket.on("close", () => {
      if (client === socket) client = null;
    });
    send(state(last));
    send(page(false));
  });

  const timer = setInterval(() => {
    const now = space.read();
    if (!now) {
      send({ type: "finished" });
      client?.end();
      clearInterval(timer);
      return setTimeout(() => process.exit(0), 100);
    }
    if (now.control !== last.control || now.helpReason !== last.helpReason) {
      last = now;
      send(state(now));
    }
    last = now;
    if (streaming) frame();
  }, 1000);

  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
  server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ port: server.address().port, token })));
}

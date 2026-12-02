// @ts-check
// A raw CDP connection over Node's WebSocket, for commands that must not load playwright-core (about
// 100 ms and 90 MB per process). Sessions are flat: a session's commands and events carry its id.

import http from "node:http";
import { BatonError } from "./errors.js";

/** @typedef {{ method: string, params: any, sessionId?: string }} CdpEvent */
/**
 * @typedef {{
 *   send: (method: string, params?: object, sessionId?: string) => Promise<any>,
 *   on: (listener: (e: CdpEvent) => void) => () => void,
 *   closed: Promise<void>,
 *   close: () => void,
 * }} Cdp
 */

/** @param {string} wsUrl @returns {Promise<Cdp>} */
export async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new BatonError("browser-unavailable", "could not connect to the agent Chrome's debugging port"));
  });
  let lastId = 0;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, method: string }>} */
  const pending = new Map();
  /** @type {Set<(e: CdpEvent) => void>} */
  const listeners = new Set();
  /** @type {() => void} */
  let markClosed = () => {};
  const closed = /** @type {Promise<void>} */ (new Promise((r) => (markClosed = () => r(undefined))));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id === undefined) {
      for (const l of listeners) l(m);
      return;
    }
    const waiter = pending.get(m.id);
    if (!waiter) return;
    pending.delete(m.id);
    if (m.error) waiter.reject(new Error(`${waiter.method}: ${m.error.message}`));
    else waiter.resolve(m.result);
  };
  ws.onclose = () => {
    for (const w of pending.values()) w.reject(new Error(`${w.method}: the CDP connection closed`));
    pending.clear();
    markClosed();
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: the CDP connection closed`));
        const id = ++lastId;
        pending.set(id, { resolve, reject, method });
        ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      }),
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    closed,
    close: () => ws.close(),
  };
}

/**
 * GET of a CDP JSON endpoint. node:http, not fetch: loading fetch costs about 10 ms per process, which
 * every baton call would pay. @param {number} port @param {string} urlPath @returns {Promise<unknown>}
 */
export function getJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: urlPath, timeout: 1000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error(`no answer on port ${port} within 1000 ms`)));
    req.on("error", reject);
  });
}

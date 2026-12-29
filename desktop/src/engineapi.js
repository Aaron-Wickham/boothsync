// The main process's own requests to the engine (test/engineapi.test.js). Nothing is thrown: an engine that isn't
// there, or doesn't answer in time, is null.
"use strict";
const http = require("node:http");

/**
 * @param {object} o
 * @param {() => number|null|undefined} o.port   the engine's, now; none yet: every answer is null
 * @param {string} o.token                       this launch's key
 */
function engineApi({ port, token }) {
  /** The answer, {status, body} (body null when it isn't JSON), or null: no engine, or nothing within `timeoutMs`. */
  function ask(method, pathname, payload, timeoutMs) {
    return new Promise((resolve) => {
      const at = port();
      if (!at) return resolve(null);
      const data = payload === undefined ? null : JSON.stringify(payload);
      const headers = { "x-boothsync-token": token };
      if (data !== null) Object.assign(headers, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
      const req = http.request({ host: "127.0.0.1", port: at, path: pathname, method, timeout: timeoutMs, headers }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("error", () => resolve(null));
        res.on("end", () => {
          let body = null;
          try {
            body = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, body });
        });
      });
      req.on("error", () => resolve(null));
      req.on("timeout", () => {
        req.destroy(); // "timeout" only says it went quiet: end it, or the answer never comes
        resolve(null);
      });
      req.end(data ?? undefined);
    });
  }

  return {
    /** The engine's JSON answer to a GET, or null: no engine, an error, not JSON, or nothing within `timeoutMs`. */
    get: async (pathname, timeoutMs = 3000) => {
      const r = await ask("GET", pathname, undefined, timeoutMs);
      return r?.status === 200 ? r.body : null;
    },
    /** Its answer to a POST with a JSON body, {status, body}, or null when it doesn't answer. */
    post: (pathname, payload, timeoutMs = 10_000) => ask("POST", pathname, payload, timeoutMs),
  };
}

module.exports = { engineApi };

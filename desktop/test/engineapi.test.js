// node --test test/  (npm test): the main process's requests to the engine (src/engineapi.js), against real local servers
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { engineApi } = require("../src/engineapi.js");

async function serve(t, answer) {
  const srv = http.createServer(answer);
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return engineApi({ port: () => srv.address().port, token: "key" });
}

test("a GET is the JSON answer; an error, or something else than JSON, is null", async (t) => {
  const api = await serve(t, (req, res) => {
    assert.equal(req.headers["x-boothsync-token"], "key");
    if (req.url === "/ok") res.end('{"a":1}');
    else if (req.url === "/text") res.end("<html>");
    else res.writeHead(500).end('{"error":"x"}');
  });
  assert.deepEqual(await api.get("/ok"), { a: 1 });
  assert.equal(await api.get("/text"), null);
  assert.equal(await api.get("/broken"), null);
});

test("a POST sends its body and gives the status with the answer", async (t) => {
  const api = await serve(t, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => res.writeHead(409).end(JSON.stringify({ method: req.method, body: JSON.parse(body) })));
  });
  assert.deepEqual(await api.post("/x", { folder: "/v/Ünder" }), { status: 409, body: { method: "POST", body: { folder: "/v/Ünder" } } });
});

test("no engine, or one that says nothing in time, is null", async (t) => {
  const quiet = await serve(t, () => {});
  assert.equal(await quiet.get("/x", 50), null);
  assert.equal(await quiet.post("/x", {}, 50), null);
  assert.equal(await engineApi({ port: () => undefined, token: "key" }).get("/x"), null);
});

// node --test test/  (npm test): what a window's pages may reach (src/guard.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { guard, lockDown } = require("../src/guard.js");

const ORIGIN = "http://127.0.0.1:8765";

test("only the engine's pages stay in the window; web links open in the browser, anything else nowhere", () => {
  const opened = [];
  const page = Object.assign(new EventEmitter(), { setWindowOpenHandler: (fn) => (page.opens = fn) });
  guard({ webContents: page }, { origin: () => ORIGIN, openExternal: (u) => opened.push(u) });
  const goes = (url) => {
    let held = false;
    page.emit("will-navigate", { preventDefault: () => (held = true) }, url);
    return !held;
  };
  assert.equal(goes(`${ORIGIN}/p/1`), true);
  assert.equal(goes("https://example.com/"), false);
  assert.equal(goes("file:///etc/hosts"), false);
  assert.deepEqual(page.opens({ url: "https://example.com/2" }), { action: "deny" });
  assert.deepEqual(page.opens({ url: "file:///etc/hosts" }), { action: "deny" });
  assert.deepEqual(opened, ["https://example.com/", "https://example.com/2"]);
});

test("the session refuses what BoothSync doesn't need, and everything to other pages", () => {
  const ses = { setPermissionRequestHandler: (fn) => (ses.request = fn), setPermissionCheckHandler: (fn) => (ses.check = fn) };
  lockDown(ses, () => ORIGIN);
  const may = (permission, requestingUrl) => {
    let answer;
    ses.request(null, permission, (a) => (answer = a), { requestingUrl });
    return answer;
  };
  assert.equal(may("fullscreen", `${ORIGIN}/`), true);
  assert.equal(may("media", `${ORIGIN}/`), false);
  assert.equal(may("fullscreen", "https://example.com/"), false);
  assert.equal(ses.check(null, "clipboard-sanitized-write", ORIGIN), true);
  assert.equal(ses.check(null, "geolocation", ORIGIN), false);
});

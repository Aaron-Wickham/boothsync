// node --test test/  (npm test): Show Project and Show Exports in Finder (src/reveal.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reveal } = require("../src/reveal.js");

async function run(what, { there = [], project = {} } = {}) {
  const did = [];
  const say = (name) => (p) => did.push([name, p]);
  await reveal({ what, id: "p1", folder: "/v/night", exists: (p) => there.includes(p), get: async (p) => (p === "/api/projects/p1" ? project : {}), showIn: say("showIn"), open: say("open"), away: say("away") });
  return did;
}

test("the project's folder; its exports, or the folder while there are none", async () => {
  assert.deepEqual(await run("project"), [["showIn", "/v/night"]]);
  assert.deepEqual(await run("exports", { there: ["/v/night/exports"] }), [["open", "/v/night/exports"]]);
  assert.deepEqual(await run("exports"), [["showIn", "/v/night"]]);
});

test("a folder someone chose that isn't there is said, not swapped for another", async () => {
  const project = { export_settings: { folder: "/Volumes/Away/out" } };
  assert.deepEqual(await run("exports", { project }), [["away", "/Volumes/Away/out"]]);
  assert.deepEqual(await run("exports", { project, there: ["/Volumes/Away/out"] }), [["open", "/Volumes/Away/out"]]);
});

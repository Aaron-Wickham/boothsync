// node --test test/  (npm test): File › Open Project… (src/openproject.js): the picker, the engine's
// POST /api/projects/open, then the window is sent to the project; refusals said plainly.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { openProject, openRecent, recentOf, samePlace } = require("../src/openproject.js");

function harness({ folder = "/Volumes/Gigs/Friday", answer, list = [] } = {}) {
  const calls = { sent: [], errors: [], posts: [] };
  const o = {
    pickFolder: async () => folder,
    post: async (p, body) => {
      calls.posts.push([p, body]);
      return answer;
    },
    get: async (p) => (p === "/api/projects" ? list : null),
    send: (id, arg) => calls.sent.push([id, arg]),
    showError: (message, detail) => calls.errors.push(detail),
  };
  return { o, calls };
}

test("a project folder opens and the window goes to it", async () => {
  const { o, calls } = harness({ answer: { status: 200, body: { id: "p1", name: "Friday" } } });
  assert.equal(await openProject(o), "p1");
  assert.deepEqual(calls.posts, [["/api/projects/open", { folder: "/Volumes/Gigs/Friday" }]]);
  assert.deepEqual(calls.sent, [["file.open", "p1"]]);
  assert.deepEqual(calls.errors, []);
});

test("cancelling the picker does nothing", async () => {
  const { o, calls } = harness({ folder: null });
  assert.equal(await openProject(o), null);
  assert.deepEqual(calls.posts, []);
  assert.deepEqual(calls.sent, []);
});

test("a project already in BoothSync is opened, found by its folder", async () => {
  const { o, calls } = harness({
    folder: "/Volumes/Gigs/Friday/",
    answer: { status: 409, body: { error: "already_open", detail: "Friday is already in BoothSync." } },
    list: [{ id: "p0", folder: "/elsewhere" }, { id: "p2", folder: "/volumes/gigs/friday" }],
  });
  assert.equal(await openProject(o), "p2");
  assert.deepEqual(calls.sent, [["file.open", "p2"]]);
});

test("a refusal shows the engine's own words; no engine says so", async () => {
  const notProject = harness({ answer: { status: 400, body: { error: "not_a_project", detail: "That folder has no BoothSync project." } } });
  assert.equal(await openProject(notProject.o), null);
  assert.deepEqual(notProject.calls.errors, ["That folder has no BoothSync project."]);
  assert.deepEqual(notProject.calls.sent, []);
  const gone = harness({ answer: null });
  await openProject(gone.o);
  assert.match(gone.calls.errors[0], /isn't answering/);
  const odd = harness({ answer: { status: 500, body: null } });
  await openProject(odd.o);
  assert.match(odd.calls.errors[0], /Try again/);
});

test("folders compare as one place however they are written", () => {
  assert.ok(samePlace("/a/b/", "/a/b"));
  assert.ok(samePlace("/A/b", "/a/B"));
  assert.equal(samePlace("/a/b", "/a/c"), false);
  assert.equal(samePlace("", "/a"), false);
});

const row = (id, over = {}) => ({ id, name: `Set ${id}`, folder: `/x/${id}`, created_at: `2026-12-0${id}`, offline: false, sync_summary: {}, ...over });

test("Open Recent: the ten newest whose folder is there", () => {
  assert.deepEqual(recentOf([row(1), row(3), row(2, { offline: true, sync_summary: null }), row(4, { offline: true })]).map((p) => p.id), [4, 3, 1]);
  assert.equal(recentOf(Array.from({ length: 12 }, (_, i) => row(i))).length, 10);
});

test("Open Recent: a project that is there opens; one removed or with no folder says so and isn't opened", async () => {
  const run = async (list) => {
    const sent = [], said = [];
    const got = await openRecent({ project: { id: 1, name: "Friday" }, get: async () => list, send: (...x) => sent.push(x), showError: (m) => said.push(m) });
    return { sent, said, got };
  };
  const here = await run([row(1)]);
  assert.deepEqual([here.sent, here.said, here.got.length], [[["file.open", 1]], [], 1]);
  const removed = await run([row(2)]);
  assert.deepEqual([removed.sent, removed.said], [[], ["Friday isn't in BoothSync any more"]]);
  assert.deepEqual(recentOf(removed.got).map((p) => p.id), [2]);
  const moved = await run([row(1, { offline: true, sync_summary: null })]);
  assert.deepEqual([moved.sent, moved.said], [[], ["Couldn't find Set 1"]]);
  const busy = await run(null); // no answer: the project's own screen says what is wrong
  assert.deepEqual([busy.sent, busy.said, busy.got], [[["file.open", 1]], [], null]);
});

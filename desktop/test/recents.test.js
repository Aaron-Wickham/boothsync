// node --test test/  (npm test): Open Recent's list, kept from launch to launch (src/recents.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { recentProjects } = require("../src/recents.js");

const A = { id: "a", name: "A", folder: "/v/a", created_at: "2026-01-02" };
const B = { id: "b", name: "B", folder: "/v/b", created_at: "2026-01-01" };
const names = (r) => r.list().map((p) => p.name);

function setUp(t, answers = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-recents-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "recent-projects.json");
  const made = { file, changes: 0, asked: 0 };
  made.open = () => recentProjects({ file, get: async () => (made.asked++, answers.shift() ?? null), changed: () => made.changes++ });
  return made;
}

test("the last list is there before the engine has said anything, and its answer takes its place", async (t) => {
  const s = setUp(t, [[A, B], null, [B]]);
  const first = s.open();
  assert.deepEqual(names(first), []);
  await first.refresh();
  assert.deepEqual(names(first), ["A", "B"]);

  const next = s.open();
  assert.deepEqual(names(next), ["A", "B"]);
  assert.equal(s.asked, 1);
  await next.refresh(); // no answer: what is there stays
  assert.deepEqual(names(next), ["A", "B"]);
  await next.refresh();
  assert.deepEqual(names(next), ["B"], "a project that is gone is dropped");
  assert.equal(s.changes, 2);
  assert.deepEqual(names(s.open()), ["B"], "and stays gone");
});

test("a kept list that is damaged, or holds something else, does no harm", (t) => {
  const s = setUp(t);
  for (const [text, expected] of [["{", []], ['{"a":1}', []], ['[null, 3, {"id":"a"}, {"id":"a","name":"A","folder":"/v"}]', ["A"]], [JSON.stringify(Array(30).fill(A)), Array(10).fill("A")]]) {
    fs.writeFileSync(s.file, text);
    assert.deepEqual(names(s.open()), expected, text);
  }
});

test("a list that can't be kept is still shown", async (t) => {
  const s = setUp(t, [[A]]);
  fs.mkdirSync(s.file);
  const r = s.open();
  await r.refresh();
  assert.deepEqual(names(r), ["A"]);
});

test("a project's folder is asked for once when it isn't known", async (t) => {
  const s = setUp(t, [[A], [A, B], [A, B]]);
  const r = s.open();
  assert.equal(await r.folderOf("a"), "/v/a");
  assert.equal(await r.folderOf("a"), "/v/a");
  assert.equal(s.asked, 1);
  assert.equal(await r.folderOf("b"), "/v/b");
  assert.equal(await r.folderOf("gone"), undefined);
});

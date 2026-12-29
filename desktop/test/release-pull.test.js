// node --test test/  (npm test): taking a bad release back (scripts/pull-release.sh), with stand-ins for gh and git:
// nothing is asked of GitHub
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const LIST = ["v1.0.9", "v1.0.10", "v1.0.31", "runtime-0123456789abcdef"].map((tagName) => ({ tagName, isDraft: false, isPrerelease: false }))
  .concat({ tagName: "v1.0.30", isDraft: false, isPrerelease: true }); // one taken back before

function pull(t, args, live = "v1.0.31") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-pull-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = path.join(dir, "calls");
  fs.writeFileSync(calls, "");
  const tool = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/bash\necho "${name} $*" >>"${calls}"\n${body}\n`, { mode: 0o755 });
  tool("gh", `case "$*" in *"release list"*) echo '${JSON.stringify(LIST)}' ;; *"-q .tagName"*) echo ${live} ;; esac`);
  tool("git", 'if [[ "$*" == *"diff --quiet"* ]]; then exit 1; fi');
  const r = spawnSync("/bin/bash", [path.join(__dirname, "..", "scripts", "pull-release.sh"), ...args], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  return { code: r.status, out: r.stdout, err: r.stderr, calls: fs.readFileSync(calls, "utf8") };
}

test("without --yes it only says what it would do", (t) => {
  const r = pull(t, ["1.0.31"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /offered 1\.0\.10 again[\s\S]*Nothing was done/, "1.0.30 was taken back too: the good one before it");
  assert.doesNotMatch(r.calls, /edit|push|clone|download/);
});

test("with --yes the update check and the page go to the version before", (t) => {
  const r = pull(t, ["1.0.31", "--yes"]);
  assert.equal(r.code, 0, r.err);
  const at = (x) => r.calls.indexOf(x);
  assert.ok(at("gh release edit v1.0.10 --repo Aaron-Wickham/boothsync-releases --latest") > 0, r.calls);
  assert.ok(at("gh release edit v1.0.31 --repo Aaron-Wickham/boothsync-releases --prerelease") > at("--latest"), "there is always a latest one");
  assert.match(r.calls, /release download v1\.0\.10 .*latest\.json/);
  assert.match(r.calls, /git .*push/);
  assert.doesNotMatch(r.calls, /delete/);
});

test("a version that isn't there, or isn't the one people are offered, is refused", (t) => {
  assert.equal(pull(t, []).code, 2);
  assert.match(pull(t, ["1.0.77", "--yes"]).err, /no release 1\.0\.77/);
  const old = pull(t, ["1.0.10", "--yes"]);
  assert.match(old.err, /people are offered: that is 1\.0\.31/);
  assert.doesNotMatch(old.calls, /edit/);
});

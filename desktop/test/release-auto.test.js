// node --test test/  (npm test): the auto-release's decisions (scripts/auto-release.sh): when a release is
// due, how a failing step is tried again, when the website's images are retaken, and the log's rotation.
// The script is loaded with MULTICUT_AUTO_RELEASE_LIB=1, which defines its functions and stops: nothing
// is built, published or written outside the scratch HOME each test makes.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "..", "scripts", "auto-release.sh");

/** Run `body` in bash with the script's functions loaded. Returns { code, out, home }. */
function sh(body, home = fs.mkdtempSync(path.join(os.tmpdir(), "multicut-auto-"))) {
  const r = spawnSync("/bin/bash", ["-c", `source "$SCRIPT"\n${body}`], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, SCRIPT, MULTICUT_AUTO_RELEASE_LIB: "1" },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr, home };
}

const HOUR = 3600;
const NOW = 1_800_000_000;
const due = (o) => {
  const a = { new: "bbb", released: "aaa", failed: "", at: String(NOW - 30 * HOUR), now: String(NOW), hours: "24", force: "", ...o };
  const r = sh(`release_due "${a.new}" "${a.released}" "${a.failed}" "${a.at}" "${a.now}" "${a.hours}" "${a.force}"`);
  return [r.code, r.out];
};

test("loading the script's functions does nothing else", () => {
  const r = sh("echo loaded");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "loaded");
  assert.deepEqual(fs.readdirSync(r.home), [], "nothing was written to HOME");
});

test("a release is due when main moved and the last release is a day old", () => {
  assert.deepEqual(due({}), [0, "due"]);
  assert.deepEqual(due({ at: String(NOW - 24 * HOUR) }), [0, "due"]);
});

test("at most one release a day: a merge soon after a release waits", () => {
  assert.deepEqual(due({ at: String(NOW - 2 * HOUR) }), [1, `wait:${22 * HOUR}`]);
  assert.deepEqual(due({ at: String(NOW - 24 * HOUR + 1) }), [1, "wait:1"]);
  // the interval is a setting; one that isn't a number falls back to a day
  assert.deepEqual(due({ at: String(NOW - 2 * HOUR), hours: "1" }), [0, "due"]);
  assert.deepEqual(due({ at: String(NOW - 2 * HOUR), hours: "soon" }), [1, `wait:${22 * HOUR}`]);
});

test("nothing new, or a commit that already failed, is not built", () => {
  assert.deepEqual(due({ new: "aaa" }), [1, "nothing-new"]);
  assert.deepEqual(due({ failed: "bbb" }), [1, "failed-before"]);
  // once main moves past the failed commit it is tried again
  assert.deepEqual(due({ new: "ccc", failed: "bbb" }), [0, "due"]);
});

test("the first release ever, and one with no record of when the last went out, are due", () => {
  assert.deepEqual(due({ released: "", at: "" }), [0, "due"]);
  assert.deepEqual(due({ at: "" }), [0, "due"]);
});

test("--force releases now, whatever the state", () => {
  assert.deepEqual(due({ force: "--force", at: String(NOW - HOUR) }), [0, "due"]);
  assert.deepEqual(due({ force: "--force", new: "aaa" }), [0, "due"]);
  assert.deepEqual(due({ force: "--force", failed: "bbb" }), [0, "due"]);
});

test("retry: a step that fails twice and then works counts as done", () => {
  const r = sh(`
    n="$HOME/n"; echo 0 >"$n"
    flaky() { local c; c=$(( $(cat "$n") + 1 )); echo "$c" >"$n"; (( c >= 3 )); }
    retry 3 0 flaky; echo "status=$? calls=$(cat "$n")"`);
  assert.match(r.out, /status=0 calls=3$/);
  assert.equal((r.out.match(/trying again/g) || []).length, 2, "each new try is logged");
});

test("retry: gives up after its tries, with the step's own status; no more calls than asked", () => {
  const r = sh(`
    n="$HOME/n"; echo 0 >"$n"
    broken() { echo $(( $(cat "$n") + 1 )) >"$n"; return 7; }
    retry 3 0 broken; echo "status=$? calls=$(cat "$n")"`);
  assert.match(r.out, /status=7 calls=3$/);
  const once = sh(`retry 1 0 false; echo "status=$?"`);
  assert.equal(once.out, "status=1");
});

test("retry: a step that works is run once, with its arguments intact", () => {
  const r = sh(`show() { printf '%s|' "$@"; }; retry 3 0 show "a b" "" c; echo " status=$?"`);
  assert.equal(r.out, "a b||c| status=0");
});

test("a blip that outlasts its retries: the release is tried again on the next runs, then gives up", () => {
  const r = sh(`
    f="$HOME/try-later"
    for run in 1 2 3 4 5; do try_later "$f" aaa 4; echo "aaa run $run: $?"; done
    try_later "$f" bbb 4; echo "bbb run 1: $? ($(cat "$f"))"
    echo "junk here" >"$f"; try_later "$f" ccc 4; echo "after a bad record: $? ($(cat "$f"))"`);
  assert.deepEqual(r.out.split("\n"), [
    "aaa run 1: 0", "aaa run 2: 0", "aaa run 3: 0", "aaa run 4: 1", "aaa run 5: 1",
    "bbb run 1: 0 (bbb 1)", // a new commit starts its own count
    "after a bad record: 0 (ccc 1)",
  ]);
});

test("the website's images are retaken only when the screens or the capture changed", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "multicut-shots-"));
  const git = (...a) => {
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
    git("add", "-A");
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const first = commit("ui/src/App.tsx", "1");
  const engineOnly = commit("engine/src/x.py", "1");
  const screens = commit("ui/src/App.tsx", "2");
  const capture = commit("desktop/scripts/capture-site.js", "1");
  const stale = (taken, released) => sh(`shots_stale "${repo}" "${taken}" "${released}"; echo $?`).out;
  assert.equal(stale(first, engineOnly), "1", "an engine-only change keeps the images");
  assert.equal(stale(first, first), "1", "the same commit keeps them");
  assert.equal(stale(first, screens), "0", "a change under ui/ retakes them");
  assert.equal(stale(screens, capture), "0", "a change to the capture script retakes them");
  assert.equal(stale("", screens), "0", "never taken: take them");
  assert.equal(stale("0123456789012345678901234567890123456789", screens), "0", "a commit this clone doesn't have: take them");
});

test("the log is set aside once it passes its size, and one old log is kept", () => {
  const r = sh(`
    log="$HOME/auto-release.log"
    printf 'old' >"$log.1"; printf '0123456789' >"$log"
    rotate_log "$log" 100; echo "small: $(cat "$log") / $(cat "$log.1")"
    rotate_log "$log" 5; echo "big: $([[ -e "$log" ]] && echo still-there || echo moved) / $(cat "$log.1")"
    rotate_log "$log" 5; echo "missing: $?"`);
  assert.deepEqual(r.out.split("\n"), ["small: 0123456789 / old", "big: moved / 0123456789", "missing: 0"]);
});

// node --test test/  (npm test): the auto-release's decisions (scripts/auto-release.sh): when a release is
// due, how a failing step is tried again, when the website's images are retaken, and the log's rotation.
// The script is loaded with BOOTHSYNC_AUTO_RELEASE_LIB=1, which defines its functions and stops: nothing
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
function sh(body, home = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-auto-"))) {
  const r = spawnSync("/bin/bash", ["-c", `source "$SCRIPT"\n${body}`], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, SCRIPT, BOOTHSYNC_AUTO_RELEASE_LIB: "1" },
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

/** upload_release with a GitHub that has `have` ("<draft?> <files>", or nothing) and serves its own latest.json. */
function upload(have) {
  return sh(`
    gh() {
      echo "gh $*" >>"$HOME/calls"
      case "$2" in
        view) [[ -n "${have}" ]] && echo "${have}" ;;
        download) local d; while [[ $# -gt 0 ]]; do [[ "$1" == --dir ]] && d="$2"; shift; done; mkdir -p "$d"; echo theirs >"$d/latest.json" ;;
      esac
    }
    BUILD="$HOME/b"; mkdir -p "$BUILD/desktop/dist" "$STATE"; echo ours >"$BUILD/desktop/dist/latest.json"
    VERSION=1.0.9 NOTES_MD=notes; upload_release; echo "code $?"; cat "$HOME/calls" "$BUILD/desktop/dist/latest.json"`).out;
}

test("a version that is out whole is never replaced: the page gets what is really out", () => {
  const out = upload("false BoothSync-1.0.9-arm64.dmg latest.json");
  assert.match(out, /code 0/);
  assert.doesNotMatch(out, /release (delete|create|upload|edit)/);
  assert.match(out, /theirs$/);
});

test("a release that isn't whole gets its files, and is never taken down first", () => {
  for (const have of ["false latest.json", "true BoothSync-1.0.9-arm64.dmg latest.json"]) {
    const out = upload(have);
    assert.doesNotMatch(out, /release delete|release create/);
    assert.match(out, /release upload v1\.0\.9 .*--clobber/);
    assert.match(out, /release edit v1\.0\.9 .*--draft=false --latest/);
    assert.match(out, /ours$/);
  }
  assert.match(upload(""), /release create v1\.0\.9/);
});

test("the quick checks come first, and the engine's run side by side", () => {
  const r = sh(`
    BUILD="$HOME/b"; mkdir -p "$BUILD"/{engine,ui,desktop/scripts}
    printf '#!/bin/bash\necho color "$@"\n' >"$BUILD/desktop/scripts/build-color.sh"; chmod +x "$BUILD/desktop/scripts/build-color.sh"
    npm() { echo "npm $*"; }; npx() { echo "npx $*"; }; uv() { echo "uv $*"; }
    run_tests`);
  assert.deepEqual(r.out.split("\n"), ["npm test", "npx tsc --noEmit", "npx vitest run", "color --optional", "uv run --frozen pytest -q -n auto --dist loadfile"]);
});

test("--force releases now, without waiting for the day", () => {
  assert.deepEqual(due({ force: "--force", at: String(NOW - HOUR) }), [0, "due"]);
  assert.deepEqual(due({ force: "--force", new: "aaa" }), [1, "already-out"], "but never a published version again");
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
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-shots-"));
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

test("an old setup's first run marks the website and the main repo's release out only when they are", () => {
  const run = (live, source, pre = "") => sh(`
    mkdir -p "$STATE"; echo abc >"$STATE/released"; ${pre}
    needs_migration && echo "needs: yes"
    migrate_state 0.1.491 "${live}" ${source}
    needs_migration || echo "needs: no"
    echo "site=$(cat "$STATE/site-published" 2>/dev/null || echo pending) source=$(cat "$STATE/source-released" 2>/dev/null || echo pending) at=$([[ -s "$STATE/released-at" ]] && echo set)"`).out.split("\n");
  // the release went out but the website failed (the page still on the one before): both stay pending where not out
  assert.deepEqual(run("0.1.488", "no").filter((l) => !l.startsWith("[")), ["needs: yes", "needs: no", "site=pending source=pending at=set"]);
  assert.deepEqual(run("0.1.488", "yes").slice(-1), ["site=pending source=abc at=set"]);
  // the page couldn't be read: not taken as out
  assert.deepEqual(run("", "yes").slice(-1), ["site=pending source=abc at=set"]);
  // everything really is out: nothing is done again
  assert.deepEqual(run("0.1.491", "yes"), ["needs: yes", "needs: no", "site=abc source=abc at=set"]);
  // a record that is already there is kept
  assert.deepEqual(run("0.1.488", "no", `echo old >"$STATE/site-published"`).slice(-1), ["site=old source=pending at=set"]);
  // what's pending is said in the log
  assert.ok(run("0.1.488", "no").some((l) => /download page is on 0\.1\.488, not 0\.1\.491/.test(l)));
});

test("a set-up with its release-at record needs no migration; one never released needs none", () => {
  assert.equal(sh(`mkdir -p "$STATE"; echo abc >"$STATE/released"; echo 1 >"$STATE/released-at"; needs_migration; echo $?`).out, "1");
  assert.equal(sh(`needs_migration; echo $?`).out, "1");
});

test("the website goes out with the new latest.json even when its images can't be taken", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-site-"));
  const r = sh(`
    export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com GIT_CONFIG_NOSYSTEM=1
    g() { git -c commit.gpgsign=false -c init.defaultBranch=main "$@"; }
    sleep() { :; }  # retries without pauses
    # the releases repo (its docs/ is the page), with the last release's page and images
    g init -q --bare -b main "$HOME/remote.git"
    g clone -q "$HOME/remote.git" "$HOME/seed" 2>/dev/null; mkdir -p "$HOME/seed/docs/shots"
    echo '{"version":"0.1.488"}' >"$HOME/seed/docs/latest.json"; echo old-shot >"$HOME/seed/docs/shots/cuts.jpg"
    g -C "$HOME/seed" add -A; g -C "$HOME/seed" commit -qm seed; g -C "$HOME/seed" push -q origin HEAD:main
    g clone -q "$HOME/remote.git" "$PAGES"
    # the build copy on the released commit, a demo copy, and this release's website files
    g init -q -b main "$BUILD"; echo x >"$BUILD/f"; g -C "$BUILD" add -A; g -C "$BUILD" commit -qm r
    released=$(git -C "$BUILD" rev-parse HEAD)
    echo '{"project":"p"}' >"$ROOT/demo.json"
    mkdir -p "$STATE/site/shots"; echo '<html>' >"$STATE/site/index.html"; echo '{"version":"0.1.491"}' >"$STATE/site/latest.json"
    capture_site() { echo "capture ran"; return 1; }  # the demo engine answered 409, say
    publish_site "$released" 0.1.491; echo "published: $?"
    git -C "$HOME/remote.git" show main:docs/latest.json
    git -C "$HOME/remote.git" show main:docs/shots/cuts.jpg
    [[ -f "$STATE/shots-taken" ]] && echo "shots-taken written" || echo "shots-taken not written"`, home);
  assert.match(r.out, /capture ran/);
  assert.match(r.out, /images weren't retaken \(the last ones stand\)/);
  assert.match(r.out, /published: 0/, r.err);
  assert.match(r.out, /\{"version":"0\.1\.491"\}/, "the new latest.json is on the page");
  assert.match(r.out, /^old-shot$/m, "the last images stand");
  assert.match(r.out, /shots-taken not written/, "the images are tried again next time");
});

test("a release from before its website files were kept: they come from its commit and its published latest.json", () => {
  const r = sh(`
    export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com GIT_CONFIG_NOSYSTEM=1
    g() { git -c commit.gpgsign=false "$@"; }
    sleep() { :; }
    g init -q --bare -b main "$HOME/remote.git"; g clone -q "$HOME/remote.git" "$PAGES" 2>/dev/null
    g init -q -b main "$BUILD"; mkdir -p "$BUILD/site/shots"; echo jpg >"$BUILD/site/shots/cuts.jpg"; echo '<html>491' >"$BUILD/site/index.html"; g -C "$BUILD" add -A; g -C "$BUILD" commit -qm r
    released=$(git -C "$BUILD" rev-parse HEAD)
    echo '<html>later' >"$BUILD/site/index.html"  # the build copy's files aren't what was released
    gh() { echo "gh $*" >&2; local d; while [[ $# -gt 0 ]]; do [[ "$1" == --dir ]] && d="$2"; shift; done; echo '{"version":"0.1.491"}' >"$d/latest.json"; }
    git() { if [[ "$*" == *" pull "* ]]; then return 0; fi; command git "$@"; }  # an empty releases repo has nothing to pull
    publish_site "$released" 0.1.491; echo "published: $?"
    cat "$PAGES/docs/index.html" "$PAGES/docs/latest.json"`);
  assert.match(r.out, /published: 0/, r.err);
  assert.match(r.out, /<html>491\n\{"version":"0\.1\.491"\}/);
  assert.match(r.err, /gh release download v0\.1\.491 --repo Aaron-Wickham\/boothsync-releases --pattern latest\.json/);
});

test("versions: 0.1.<commits> up to the 1.0 base, then 1.0.<merges since>, the first merge being 1.0.0", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-ver-"));
  const git = (...a) => {
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  git("commit", "-q", "--allow-empty", "-m", "two");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "work");
  for (const m of ["a", "b", "c"]) git("commit", "-q", "--allow-empty", "-m", m);
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "work", "-m", "merge work");
  const first = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "direct");
  const of = (c) => sh(`BUILD="${repo}"; V1_BASE="${base}"; version_of ${c}`).out;
  assert.equal(of(`${base}~1`), "0.1.1");
  assert.equal(of(base), "0.1.2", "the base itself keeps its old number");
  assert.equal(of(first), "1.0.0", "a merge of many commits is one step");
  assert.equal(of("HEAD"), "1.0.1");
});

/** The two runtime pack steps with a GitHub that answers `gh`. */
function packSteps(gh, body) {
  return sh(`BUILD="$HOME/b"; RUNTIME_KEY=k1; dir="$BUILD/desktop/build/runtime/k1"; mkdir -p "$dir"
    give() { local d; while [[ $# -gt 0 ]]; do [[ "$1" == --dir ]] && d="$2"; shift; done; mkdir -p "$d"; echo '{"sha256":"theirs"}' >"$d/runtime.json"; }
    gh() { ${gh}; }
    ours() { RUNTIME_SHA="$1"; echo '{"sha256":"'"$1"'"}' >"$dir/runtime.json"; }
    ${body}`);
}

test("a GitHub that can't be asked is never taken for a pack that isn't published", () => {
  const away = "echo 'error connecting to api.github.com' >&2; return 1";
  assert.equal(packSteps(away, "fetch_runtime_manifest").code, 1);
  assert.equal(packSteps(away, `ours ours; upload_runtime`).code, 1);
  assert.equal(packSteps("echo 'release not found' >&2; return 1", "fetch_runtime_manifest").code, 0);
});

test("an installer is never published naming another pack than the one people download", () => {
  const there = `[[ "$2" == view ]] || give "$@"`;
  const other = packSteps(there, `ours ours; upload_runtime; upload_runtime; code=$?; cat "$dir/runtime.json"; exit $code`);
  assert.equal(other.code, 1);
  assert.match(other.out, /"theirs"\}\s*$/);
  assert.equal(packSteps(there, `ours theirs; upload_runtime`).code, 0);
});

test("a lock counts only while its run is going, and no longer than a run may take", () => {
  const live = (pid, at) => sh(`mkdir "$HOME/l"; ${pid ? `echo ${pid} >"$HOME/l/pid";` : ""} ${at ? `echo ${at} >"$HOME/l/at";` : ""} lock_live "$HOME/l" 100000 3600; echo $?`).out;
  assert.equal(live("$$", 99000), "0");
  assert.equal(live("$$", ""), "0", "a lock from before its time was kept");
  assert.equal(live("$$", 90000), "1", "the number is another program's by now");
  assert.equal(live("99999999", 99000), "1");
  assert.equal(live("", ""), "1");
});

test("a run that hangs is ended, with everything it started, and says so", () => {
  const r = sh(`
    trap 'echo "told"; exit 3' TERM
    watch_run $$ 1 1 &
    ( cd / && bash -c 'sleep 61.7; echo "went on"' )
    echo "next step"`);
  assert.equal(r.code, 3, r.err);
  assert.equal(r.out, "told");
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 61.7"]).status, 0, "nothing left behind");
});

test("one that ignores being told is ended by force", () => {
  const r = sh(`trap '' TERM; watch_run $$ 1 1 & bash -c 'trap "" TERM; while :; do sleep 1; done'`);
  assert.equal(r.code, null);
});

test("a run that ends in time takes its watch with it", () => {
  const r = sh(`watch_run $$ 62.9 & w=$!; sleep 0.5; kill $w; wait $w; echo "ended $?"`);
  assert.equal(r.out, "ended 0");
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 62.9"]).status, 0);
});

test("a step with a time limit: its own status when it ends in time, and its watch goes with it", () => {
  const r = sh(`show() { printf '%s|' "$@"; return 3; }; limited 63.7 show "a b" ""; echo " $?"; limited 63.7 true; echo $?; ls "\${TMPDIR:-/tmp}" | grep -c "boothsync-limit" || true`);
  assert.match(r.out, /^a b\|\| 3\n0/, r.err);
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 63.7"]).status, 0);
});

test("a step past its limit is ended with everything it started, and the run goes on", () => {
  const at = Date.now();
  const r = sh(`limited 1 bash -c 'sleep 64.7 & sleep 64.7; echo "went on"'; echo "status $?"`);
  assert.equal(r.out, "status 124", r.err);
  assert.ok(Date.now() - at < 30_000);
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 64.7"]).status, 0, "nothing left behind");
});

test("a step past its limit starts nothing more while it is being ended, however slowly that goes", () => {
  // a pause after every signal: the time a busy Mac can leave between ending a command and ending its shell
  const r = sh(`
    kill() { builtin kill "$@"; local code=$?; sleep 0.3; return $code; }
    limited 1 bash -c 'bash -c "sleep 68.7; echo inner went on"; echo "went on"'; echo "status $?"`);
  assert.equal(r.out, "status 124", r.err);
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 68.7"]).status, 0, "nothing left behind");
});

test("the watch over the whole run still ends one that is inside a limited step", () => {
  const r = sh(`
    trap 'echo "told"; exit 3' TERM
    watch_run $$ 1 1 &
    limited 66.7 bash -c 'sleep 65.7; echo "went on"'
    echo "next step"`);
  assert.deepEqual([r.code, r.out], [3, "told"], r.err);
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 6[56].7"]).status, 0, "nothing left behind");
});

/** The build copy with a stand-in engine Python that runs `python`, and a models build that makes one file. */
const modelSteps = (python, body) => sh(`
  mkdir -p "$BUILD/engine/.venv/bin" "$BUILD/desktop/scripts"
  printf '%s\n' '#!/bin/bash' '${python}' >"$BUILD/engine/.venv/bin/python"
  printf '%s\n' '#!/bin/bash' 'M="$(dirname "$0")/../build/models"; mkdir -p "$M/torch"; echo built >"$M/torch/beat"; touch "$M/.beat_this.ready"' >"$BUILD/desktop/scripts/build-models.sh"
  chmod +x "$BUILD/engine/.venv/bin/python" "$BUILD/desktop/scripts/build-models.sh"
  ${body}`);

test("the real-model tests run on the models just built, in a home of their own, never ~/.boothsync", () => {
  const r = modelSteps('echo "$* | $HOME | ${BOOTHSYNC_HOME:-} | ${BOOTHSYNC_SLOW_TESTS:-} | $(pwd)"', `
    mkdir -p "$MODEL_HOME/.boothsync/models/torch" "$MODEL_HOME/.boothsync/models/htdemucs"; echo old >"$MODEL_HOME/.boothsync/models/torch/old"; echo stem >"$MODEL_HOME/.boothsync/models/htdemucs/stem"
    get_models && model_tests; echo "status $?"; cd "$MODEL_HOME/.boothsync/models" && find . -type f | sort; ls -A "$HOME"`);
  const home = `${r.home}/.boothsync-release/model-tests`;
  const engine = `${r.home}/.boothsync-release/build/engine`;
  assert.deepEqual(r.out.split("\n"), [
    `-m boothsync.analysis.models --download | ${home} | ${home}/.boothsync |  | ${engine}`,
    `-m pytest -q -m slow | ${home} |  | 1 | ${engine}`,
    "status 0", "./.beat_this.ready", "./htdemucs/stem", "./torch/beat", ".boothsync-release",
  ], r.err);
});

test("real-model tests that fail are the commit's fault; ones that never end are not, and the log says so", () => {
  assert.equal(modelSteps("exit 1", 'model_tests; echo "status $?"').out, "status 1");
  const late = modelSteps("sleep 67.7", 'MODEL_TESTS_MAX=1; model_tests; echo "status $?"').out;
  assert.match(late, /the real-model tests were still going after 1 seconds: ended\nstatus 2$/);
  assert.notEqual(spawnSync("pgrep", ["-f", "sleep 67.7"]).status, 0);
});

test("a release stops at the real-model tests, before anything is built or published", () => {
  const run = (models, tests) => sh(`
    mkdir -p "$STATE"; NEW=abc; VERSION=1.0.9
    sleep() { :; }
    checkout() { echo checkout; }; run_tests() { echo tests; }
    get_models() { echo models; return ${models}; }; model_tests() { echo model-tests; return ${tests}; }
    node() { echo node; return 1; }; npm() { echo npm; }; gh() { echo gh; }
    build_release; echo "status $? at: $STEP"`).out.split("\n").filter((l) => !l.startsWith("["));
  assert.deepEqual(run(0, 1), ["checkout", "tests", "models", "model-tests", "status 1 at: the tests with the real models"]);
  assert.deepEqual(run(0, 2).at(-1), "status 2 at: the tests with the real models");
  assert.deepEqual(run(1, 0), ["checkout", "tests", "models", "models", "models", "status 2 at: getting the analysis models"]);
  assert.deepEqual(run(0, 0), ["checkout", "tests", "models", "model-tests", "node", "status 1 at: the release notes"], "and goes on when they pass");
});

// ---- the release's own GitHub token (own_token) ----
const tokenFile = (home, text, mode) => {
  const f = path.join(home, "github-token");
  fs.writeFileSync(f, text);
  fs.chmodSync(f, mode);
  return f;
};
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-auto-"));

test("no token file: nothing changes, and this Mac's own login is used", () => {
  const r = sh('own_token "$HOME/github-token"; echo "code=$? gh=${GH_TOKEN:-none} git=${GIT_CONFIG_COUNT:-none}"');
  assert.equal(r.out, "code=1 gh=none git=none");
});

test("a token file signs gh and git in with it, and never prints it", () => {
  const home = newHome();
  tokenFile(home, "  made-up-token-123\n\n", 0o600);
  const r = sh(
    'own_token "$HOME/github-token"; echo "code=$?"; echo "gh=$GH_TOKEN"; ' +
      'git config --get-all credential.https://github.com.helper | tr "\n" "|"; echo; echo "prompt=$GIT_TERMINAL_PROMPT"',
    home,
  );
  const [code, gh, helpers, prompt] = r.out.split("\n");
  assert.equal(code, "code=0", r.err);
  assert.equal(gh, "gh=made-up-token-123", "spaces and the line end are dropped");
  assert.ok(helpers.endsWith("|!gh auth git-credential|"), `the keychain's login is dropped, then gh is asked: ${helpers}`);
  assert.equal(prompt, "prompt=0", "git never stops to ask at a prompt");
  const quiet = sh('own_token "$HOME/github-token"', home);
  assert.equal(quiet.out + quiet.err, "", "nothing is printed");
});

test("git really gets the token for github.com, and not for another host", () => {
  const home = newHome();
  tokenFile(home, "made-up-token-456", 0o600);
  // a stand-in gh that answers the way `gh auth git-credential` does, from GH_TOKEN
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), '#!/bin/bash\n[[ "$3" == "get" ]] && printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"\n', { mode: 0o755 });
  const ask = (host) =>
    sh(`export PATH="${bin}:$PATH"; own_token "$HOME/github-token"; printf "protocol=https\\nhost=${host}\\n\\n" | git credential fill 2>&1 | grep -c "password=made-up-token-456"`, home).out;
  assert.equal(ask("github.com"), "1");
  assert.equal(ask("example.com"), "0", "the token goes to github.com only");
});

test("a token file others can read, or an empty one, is refused", () => {
  const open = newHome();
  tokenFile(open, "made-up-token-789", 0o644);
  const a = sh('own_token "$HOME/github-token"; echo "code=$? gh=${GH_TOKEN:-none}"', open);
  assert.match(a.out, /can be read by others \(mode 644\): chmod 600 /);
  assert.match(a.out, /code=2 gh=none$/);
  assert.ok(!a.out.includes("made-up-token-789"), "the token is not printed");
  const empty = newHome();
  tokenFile(empty, "\n", 0o600);
  const b = sh('own_token "$HOME/github-token"; echo "code=$? gh=${GH_TOKEN:-none}"', empty);
  assert.match(b.out, /the token file is empty/);
  assert.match(b.out, /code=2 gh=none$/);
});

test("the installer builder never publishes by itself, token or not: all three configs say so", () => {
  // With GH_TOKEN in the environment (the release's own token) electron-builder looks for a place to publish to,
  // finds none, and stops the build: "Cannot read properties of null (reading 'channel')". 1.0.58's first run did.
  for (const file of ["electron-builder.repo.js", "electron-builder.bundled.js", "electron-builder.runtime.js"]) {
    const config = require(path.join(__dirname, "..", file));
    assert.equal(Object.hasOwn(config, "publish"), true, `${file}: publish is set`);
    assert.equal(config.publish, null, `${file}: publish is null`);
  }
});

#!/bin/bash
# Keeps BoothSync on main, on this Mac and for everyone else. launchd runs it every 15 minutes
# (scripts/setup-auto-release.sh); `npm run auto-release` runs it now (`-- --force` doesn't wait for the day to pass).
#
#   1. The shared installer. When main has moved since the last release, and the last release is at
#      least a day old (see "One release a day" below), a clean copy of main (~/.boothsync-release/build) is
#      tested (engine, UI and desktop suites), builds the .dmg numbered 1.0.<merges to main since 1.0> (see version_of), starts the
#      frozen engine once to see that it answers (scripts/smoke-engine.sh, inside `npm run dist`), opens the packed
#      app once to see its first screen (scripts/smoke-app.sh, the same) and only then publishes it, with latest.json, as a release of the public repo below. Every shared copy's
#      update check reads that latest.json (package.json "updateFeed"), and so can the download page
#      (site/). The same release, with the same notes, goes to the main repo too, tagged on the commit it
#      was built from, and the notes are the app's What's New (src/whatsnew.json, written into the build):
#      one set of notes, three places (scripts/release-notes.js). The download page (site/) is published
#      from the releases repo's docs/ folder (GitHub Pages) with this release's latest.json beside it,
#      and its product images taken from this release's app on a copy of a real set (~/.boothsync-release/demo,
#      made by setup-auto-release.sh --demo; scripts/capture-site.js) when the screens changed.
#   2. This Mac's BoothSync. ~/Applications/BoothSync.app runs from its own clean copy of main
#      (~/.boothsync-release/app), never from the folder code is written in, so it never runs half-done work.
#      That copy moves to the new main only while BoothSync is closed: replacing the code under a
#      running engine would break it mid-session.
#
# One release a day. The app isn't signed by Apple yet, so everyone who updates has to allow the new copy
# once (System Settings › Open Anyway). A release per merge would ask that of them several times a day:
# so a release goes out only when the last one is BOOTHSYNC_RELEASE_EVERY_HOURS old (default 24). Merges
# in between wait and go out together, with all their notes. `--force` releases now, unless main is what is already out: a published version's
# files are never replaced, so a number always means one build (merge something, or pull-release.sh a bad one).
#
# What stops a release: a failing test, a build that fails, an engine that doesn't start, an app that doesn't open. That commit is
# not tried again until main moves (or --force); a notification says which step, the log has the rest.
# A blip (npm, GitHub, the network) is not the commit's fault: the step is tried again first, with a
# longer pause each time (retry), and if it still fails the whole release is tried again on the next
# runs (try_later: four runs, then it counts as failed like the rest). The main repo's release and the website each have their
# own state (state/source-released, state/site-published): one that didn't go through is tried again on
# every run until it does, without building anything again.
#
# The small installer. The release is built with `npm run dist:runtime`: an installer of the app, its screens
# and BoothSync's own code, whose libraries, ffmpeg and models are the runtime pack (scripts/runtime-pack.js,
# src/runtime.js), published once per key as its own release here (tag runtime-<key>, never marked latest). A
# release whose key is already published doesn't pack or upload it again. BOOTHSYNC_RUNTIME_PACK=0 makes the
# full installer instead (`npm run dist`), with everything in it.
#
# A run that takes longer than MAX_RUN (something hangs) is ended, with a notification naming the step: launchd starts
# no other while it lives, so nothing would ever go out again. It counts as a try that failed for another reason.
#
# The tests that use the real models (engine tests marked slow) run once the models are built, on the very ones that
# ship. They have MODEL_TESTS_MAX seconds; taking longer counts as a try that failed for another reason.
#
# Nothing here touches ~/.boothsync, your projects or the folder you work in.
#
# No `set -e` here, on purpose: every step's failure is handled where it happens (a release that fails
# must still write its state and send its notification, and part 2 must still run).
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin"

RELEASES="Aaron-Wickham/boothsync-releases"  # public: the installers people download
# The download link inside latest.json keeps the repo's old name, which GitHub redirects: copies of the app
# from before 0.1.510 accept only links into multicut-releases, and would never see an update otherwise.
# So no repo may ever be made under the old names (Aaron-Wickham/multicut, multicut-releases): it would
# end the redirect, and with it every older copy's update check.
FEED_DOWNLOADS="Aaron-Wickham/multicut-releases"
SOURCE="Aaron-Wickham/boothsync"              # the code: the same release, tagged on the commit it was built from
ROOT="$HOME/.boothsync-release"
BUILD="$ROOT/build"
APPDIR="$ROOT/app"
UPDATING="$APPDIR/desktop/build/.updating"  # this Mac's copy is being replaced: BoothSync opened meanwhile waits (src/updating.js)
PAGES="$ROOT/pages"   # a clone of the releases repo: its docs/ is the download page (GitHub Pages)
STATE="$ROOT/state"
LOG="$ROOT/auto-release.log"
TOKEN_FILE="$ROOT/github-token"   # optional: the release's own GitHub token (own_token below)
LOG_MAX_BYTES=5000000                                   # then it becomes auto-release.log.1 (one is kept)
RELEASE_EVERY_HOURS="${BOOTHSYNC_RELEASE_EVERY_HOURS:-${MULTICUT_RELEASE_EVERY_HOURS:-24}}"
CAPTURE_PORT="${BOOTHSYNC_CAPTURE_PORT:-${MULTICUT_CAPTURE_PORT:-8798}}"          # the demo engine the website's images are taken from
SITE_FEED="${BOOTHSYNC_SITE_FEED:-https://aaron-wickham.github.io/boothsync-releases/latest.json}"  # the page's own copy
MAX_RUN="${BOOTHSYNC_MAX_RUN:-14400}"                     # seconds a run may take; a release is usually about 15 minutes
MODEL_TESTS_MAX="${BOOTHSYNC_MODEL_TESTS_MAX:-900}"       # seconds the real-model tests may take; usually about a minute
MODEL_HOME="$ROOT/model-tests"                            # their home folder: the models built here, and the stem model, kept
FORCE="${1:-}"
CAPTURE_EPID=""
WATCH_PID=""
RELEASING=""
STEP=""

say() { echo "[$(date '+%F %T')] $*"; }
notify() { osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1 || true; }

# retry <tries> <first pause, seconds> <command…>: run it until it succeeds, at most <tries> times, the
# pause doubling each time. Returns the last failure's status.
retry() {
  # (its own names start with _retry: a function it runs sees them, and must not mistake them for its own)
  local _retry_tries="$1" _retry_pause="$2" _retry_n=1 _retry_code
  shift 2
  while true; do
    "$@" && return 0
    _retry_code=$?
    if (( _retry_n >= _retry_tries )); then return "$_retry_code"; fi
    say "failed ($_retry_code), trying again in ${_retry_pause}s ($_retry_n of $((_retry_tries - 1))): $*"
    sleep "$_retry_pause"
    _retry_pause=$((_retry_pause * 2))
    _retry_n=$((_retry_n + 1))
  done
}

# lock_live <lock folder> <now> <max age>: is the run that made it still going? Its process must be there, and the
# lock no older than a run may be: after a restart of the Mac the number may be another program's.
lock_live() {
  local pid at
  pid=$(cat "$1/pid" 2>/dev/null) || return 1
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null || return 1
  at=$(cat "$1/at" 2>/dev/null) || at=""
  [[ ! "$at" =~ ^[0-9]+$ ]] || (( $2 - at <= $3 ))
}

# end_tree <pid> <signal> [<pid to spare>]: a process and everything it started, the youngest first. Each is stopped
# before what it started is ended: a shell whose command was just ended would go on to its next one. The signal
# waits while it is stopped, and is the first thing it gets when it continues.
end_tree() {
  local child
  if [[ "$1" == "${3:-}" ]]; then return 0; fi
  kill -STOP "$1" 2>/dev/null || true
  for child in $(pgrep -P "$1"); do end_tree "$child" "$2" "${3:-}"; done
  kill "-$2" "$1" 2>/dev/null || true
  kill -CONT "$1" 2>/dev/null || true
}

# watch_run <pid> <seconds>: end that run when it is still going after that long. It is told first (its TERM trap
# waits for the step in hand), then what it is waiting for is ended, by force if need be.
watch_run() {
  local run="$1" seconds="$2" me child
  me=$(exec sh -c 'echo $PPID')  # this subshell's own number (bash 3 has no BASHPID)
  sleep "$seconds" &
  child=$!
  trap 'kill "$child" 2>/dev/null; exit 0' TERM
  wait "$child"
  kill -TERM "$run" 2>/dev/null || return 0
  for child in $(pgrep -P "$run"); do end_tree "$child" TERM "$me"; done
  sleep "${3:-20}"
  end_tree "$run" KILL "$me"
}

# limited <seconds> <command…>: run it, but end it and everything it started when it is still going after that long.
# Returns its status, or 124 when it was ended. The command stays in front (a run that is told to stop ends it too).
limited() {
  local seconds="$1" late
  shift
  late=$(mktemp "${TMPDIR:-/tmp}/boothsync-limit.XXXXXX") || return 1
  (
    me=$(exec sh -c 'echo $PPID')
    (
      watch=$(exec sh -c 'echo $PPID')
      nap=""
      trap 'kill "$nap" 2>/dev/null; exit 0' TERM
      sleep "$seconds" &
      nap=$!
      wait "$nap"
      echo late >"$late"
      for child in $(pgrep -P "$me"); do end_tree "$child" TERM "$watch"; done
      sleep 5
      for child in $(pgrep -P "$me"); do end_tree "$child" KILL "$watch"; done
    ) &
    watcher=$!
    "$@"
    code=$?
    if [[ ! -s "$late" ]]; then kill "$watcher" 2>/dev/null; fi
    wait "$watcher" 2>/dev/null
    exit "$code"
  )
  local code=$?
  if [[ -s "$late" ]]; then code=124; fi
  rm -f "$late"
  return "$code"
}

# release_due <main's sha> <released sha> <failed sha> <released at, epoch seconds> <now> <hours> <force>
# Says why on stdout and returns 0 only when a release should be built now:
#   due | nothing-new | already-out | failed-before | wait:<seconds until the last release is old enough>
release_due() {
  local new="$1" released="$2" failed="$3" at="$4" now="$5" hours="$6" force="$7"
  if [[ "$new" == "$released" ]]; then
    if [[ "$force" == "--force" ]]; then echo "already-out"; else echo "nothing-new"; fi
    return 1
  fi
  if [[ "$force" == "--force" ]]; then echo "due"; return 0; fi
  if [[ "$new" == "$failed" ]]; then echo "failed-before"; return 1; fi
  [[ "$hours" =~ ^[0-9]+$ ]] || hours=24
  if [[ "$at" =~ ^[0-9]+$ ]] && (( now - at < hours * 3600 )); then
    echo "wait:$(( at + hours * 3600 - now ))"
    return 1
  fi
  echo "due"
}

# shots_stale <git folder> <sha the images were last taken at> <released sha>: 0 when the screens (ui/) or
# the way they are captured changed between the two, or when that can't be told.
shots_stale() {
  local dir="$1" taken="$2" released="$3"
  [[ -n "$taken" ]] || return 0
  [[ "$taken" == "$released" ]] && return 1
  git -C "$dir" cat-file -e "$taken" 2>/dev/null || return 0
  if git -C "$dir" diff --quiet "$taken" "$released" -- ui desktop/scripts/capture-site.js desktop/scripts/capture-result.js desktop/scripts/site-variants.js 2>/dev/null; then
    return 1
  fi
  return 0
}

# try_later <record file> <sha> <max runs>: a step that failed for a reason that isn't the commit's (the
# network, GitHub, npm) after its retries. Counts the runs that ended that way for this commit; returns
# 0 ("try again on the next run") until it has happened <max runs> times, then 1 ("give up on it").
try_later() {
  local file="$1" sha="$2" max="$3" seen=0 was=""
  if [[ -f "$file" ]]; then read -r was seen <"$file" || true; fi
  if [[ "$was" != "$sha" || ! "$seen" =~ ^[0-9]+$ ]]; then seen=0; fi
  seen=$((seen + 1))
  echo "$sha $seen" >"$file"
  (( seen < max ))
}

# rotate_log <file> <max bytes>: a log past its size becomes <file>.1
rotate_log() {
  local log="$1" max="$2" size
  size=$({ wc -c <"$log"; } 2>/dev/null || echo 0)
  if (( size > max )); then mv -f "$log" "$log.1"; fi
}

state() { cat "$STATE/$1" 2>/dev/null || true; }
# Version numbers. Up to V1_BASE (the last 0.1 commit on main) a commit is 0.1.<commits on main>, as it
# always was, so releases already out keep their numbers. After it, main is 1.0.<merges since then>: the
# first merge is 1.0.0, the next 1.0.1 (counted along main's own line, --first-parent).
V1_BASE="a6f33f54d68d53af4559db8ed59c357b5cbf8166"
version_of() {
  local sha
  sha=$(git -C "$BUILD" rev-parse "$1" 2>/dev/null) || sha=""
  if [[ -n "$sha" && "$sha" != "$V1_BASE" ]] && git -C "$BUILD" merge-base --is-ancestor "$V1_BASE" "$sha" 2>/dev/null; then
    echo "1.0.$(( $(git -C "$BUILD" rev-list --count --first-parent "$V1_BASE..$sha") - 1 ))"
  else
    echo "0.1.$(git -C "$BUILD" rev-list --count "$1")"
  fi
}

# The version the download page's latest.json (GitHub Pages, what people and the page see) says, or nothing.
live_site_version() {
  curl -fsL --max-time 20 "$SITE_FEED?at=$(date +%s)" 2>/dev/null \
    | node -e 'let s=""; process.stdin.on("data", (d) => s += d).on("end", () => { try { console.log(JSON.parse(s).version || "") } catch { console.log("") } })' 2>/dev/null || true
}

# yes when the main repo has a release tagged v<version>, else no
source_has_release() {
  if gh release view "v$1" --repo "$SOURCE" >/dev/null 2>&1; then echo yes; else echo no; fi
}

# 0 for a setup from before the website and the main repo's release had their own state (it has
# state/released but no state/released-at): migrate_state brings it up to date.
needs_migration() { [[ -n "$(state released)" && ! -f "$STATE/released-at" ]]; }

# migrate_state <released version> <the live page's version> <main repo has that release: yes|no>
# The last release is taken as as old as its record. The website and the main repo's release count as
# out only when they really are (the live latest.json says that version; the main repo has its tag):
# what isn't is left pending, so the runs below try it again (an old run could publish the installer and
# then fail on the website).
migrate_state() {
  local version="$1" live="$2" source="$3" released
  released=$(state released)
  stat -f %m "$STATE/released" >"$STATE/released-at" 2>/dev/null || date +%s >"$STATE/released-at"
  if [[ ! -f "$STATE/source-released" ]]; then
    if [[ "$source" == "yes" ]]; then echo "$released" >"$STATE/source-released"
    else say "the main repo has no release of $version yet: it is made on this run"; fi
  fi
  if [[ ! -f "$STATE/site-published" ]]; then
    if [[ -n "$live" && "$live" == "$version" ]]; then echo "$released" >"$STATE/site-published"
    else say "the download page is on ${live:-an unknown version}, not $version: it is published on this run"; fi
  fi
}

# Move a clean copy to `NEW` and bring its engine environment and node modules up to date.
# Node modules are installed without running the packages' own install scripts (nothing the build uses
# needs one), except Electron's, which fetches the Electron app the website's images are taken with.
checkout() {
  local dir="$1"
  retry 3 20 git -C "$dir" fetch -q origin main || return 1  # each copy is its own clone: it needs main's commits too
  # -f: a clean copy is never edited by hand, so a stray file in it (a leftover from a test) never blocks a release
  git -C "$dir" checkout -q -f --detach "$NEW" && git -C "$dir" reset -q --hard "$NEW" && git -C "$dir" clean -qfd -e build/ || return 1
  (cd "$dir/engine" && retry 3 20 uv sync --frozen -q) || return 1
  local mod
  for mod in ui desktop; do
    local lock="$dir/$mod/package-lock.json" stamp="$dir/$mod/node_modules/.lock-sha"
    local sha; sha=$(shasum "$lock" | cut -d' ' -f1)
    if [[ ! -d "$dir/$mod/node_modules" || "$(cat "$stamp" 2>/dev/null)" != "$sha" ]]; then
      (cd "$dir/$mod" && retry 3 20 npm ci --ignore-scripts --no-audit --no-fund --loglevel=error) || return 1
      if [[ "$mod" == "desktop" ]]; then
        (cd "$dir/$mod" && retry 3 20 node node_modules/electron/install.js) || return 1
      fi
      echo "$sha" >"$stamp"
    fi
  done
}

# The three suites, on the clean copy, the quick ones first. A failure stops the release.
run_tests() {
  STEP="the desktop tests"
  (cd "$BUILD/desktop" && npm test) || return 1
  STEP="the UI checks"
  (cd "$BUILD/ui" && npx tsc --noEmit && npx vitest run) || return 1
  STEP="the engine tests"
  "$BUILD/desktop/scripts/build-color.sh" --optional || return 1  # its tests run where it is
  (cd "$BUILD/engine" && uv run --frozen pytest -q -n auto --dist loadfile) || return 1
}

# The models that ship, then the stem model the tests need beside them (downloaded once from its author's page and
# checked, as the app does; it never goes into build/models).
get_models() {
  local models="$MODEL_HOME/.boothsync/models"
  "$BUILD/desktop/scripts/build-models.sh" || return 1
  mkdir -p "$models" && rm -rf "$models/torch" "$models/.beat_this.ready" \
    && cp -R "$BUILD/desktop/build/models/." "$models/" || return 1
  (cd "$BUILD/engine" && HOME="$MODEL_HOME" BOOTHSYNC_HOME="$MODEL_HOME/.boothsync" .venv/bin/python -m boothsync.analysis.models --download)
}

# The engine tests that use the real models: nowhere else are they run (they are too large for CI). 0 passed, 1 failed,
# 2 stopped for taking too long. HOME is theirs, so the models they copy are the ones built here.
model_tests() {
  local code=0
  # shellcheck disable=SC2016
  HOME="$MODEL_HOME" BOOTHSYNC_SLOW_TESTS=1 limited "$MODEL_TESTS_MAX" \
    bash -c 'cd "$1" && exec .venv/bin/python -m pytest -q -m slow' - "$BUILD/engine" || code=$?
  if (( code == 124 )); then
    say "the real-model tests were still going after $MODEL_TESTS_MAX seconds: ended"
    return 2
  fi
  (( code == 0 ))
}

# The installer and its latest.json, as a release of the public repo. One that is already out whole (an earlier try
# got through, and only its answer was lost) stays exactly as it is: people have it. One that isn't whole gets its files.
upload_release() {
  local have dist="$BUILD/desktop/dist" theirs="$STATE/theirs"
  if have=$(gh release view "v$VERSION" --repo "$RELEASES" --json isDraft,assets -q '"\(.isDraft) \([.assets[].name] | join(" "))"' 2>/dev/null); then
    if [[ "$have" == "false "*"BoothSync-$VERSION-arm64.dmg"* && "$have" == *"latest.json"* ]]; then
      say "$VERSION is already out: its files stay as they are"
      rm -rf "$theirs" && gh release download "v$VERSION" --repo "$RELEASES" --pattern latest.json --dir "$theirs" \
        && mv -f "$theirs/latest.json" "$dist/latest.json" && rm -rf "$theirs"
      return
    fi
    gh release upload "v$VERSION" --repo "$RELEASES" --clobber "$dist/BoothSync-$VERSION-arm64.dmg" "$dist/latest.json" \
      && gh release edit "v$VERSION" --repo "$RELEASES" --title "BoothSync $VERSION" --notes "$NOTES_MD" --draft=false --latest
    return
  fi
  gh release create "v$VERSION" --repo "$RELEASES" --title "BoothSync $VERSION" --notes "$NOTES_MD" --latest \
    "$BUILD/desktop/dist/BoothSync-$VERSION-arm64.dmg" "$BUILD/desktop/dist/latest.json"
}

# Whether runtime-$RUNTIME_KEY is a release: 0 yes, 1 no, 2 GitHub couldn't be asked. "Couldn't ask" is never
# "no": the installer would name a pack made again here, whose SHA-256 isn't the published one's, and no
# download of it would ever pass.
runtime_published() {
  local said
  said=$(gh release view "runtime-$RUNTIME_KEY" --repo "$RELEASES" 2>&1) && return 0
  if grep -qi "release not found" <<<"$said"; then return 1; fi
  say "couldn't ask GitHub about runtime pack $RUNTIME_KEY: $said"
  return 2
}

# The runtime pack: when runtime-$RUNTIME_KEY is already a release, its
# runtime.json goes where `runtime-pack.js pack` looks, so this build points at that archive and makes none.
fetch_runtime_manifest() {
  local dir="$BUILD/desktop/build/runtime/$RUNTIME_KEY" there=0
  runtime_published || there=$?
  if [[ $there -eq 2 ]]; then return 1; fi
  if [[ $there -eq 0 ]]; then
    mkdir -p "$dir" && rm -f "$dir/runtime.json" \
      && gh release download "runtime-$RUNTIME_KEY" --repo "$RELEASES" --pattern runtime.json --dir "$dir" || return 1
    say "runtime pack $RUNTIME_KEY is already published: reused"
  fi
}

# A runtime pack that isn't published yet, before the installer that needs it.
upload_runtime() {
  [[ -n "${RUNTIME_KEY:-}" ]] || return 0
  local dir="$BUILD/desktop/build/runtime/$RUNTIME_KEY" sha="$RUNTIME_SHA" there=0 theirs
  runtime_published || there=$?
  if [[ $there -eq 2 ]]; then return 1; fi
  if [[ $there -eq 0 ]]; then  # the engine didn't change: the installer must name that very pack
    rm -rf "$dir/published" && gh release download "runtime-$RUNTIME_KEY" --repo "$RELEASES" --pattern runtime.json --dir "$dir/published" || return 1
    theirs=$(node -e 'console.log(require(process.argv[1]).sha256)' "$dir/published/runtime.json") || return 1
    if [[ "$theirs" == "$sha" ]]; then return 0; fi
    say "runtime pack $RUNTIME_KEY is published with another SHA-256 ($theirs) than this build's ($sha)"
    cp "$dir/published/runtime.json" "$dir/runtime.json"  # the next try builds on the published one
    return 1
  fi
  gh release create "runtime-$RUNTIME_KEY" --repo "$RELEASES" --latest=false --title "BoothSync runtime $RUNTIME_KEY" \
    --notes "BoothSync's engine, ffmpeg and analysis models, downloaded once by the app itself (not an installer). SHA-256: \`$sha\`" \
    "$dir/boothsync-runtime-$RUNTIME_KEY.tar.gz" "$dir/runtime.json" || return 1
  rm -f "$dir/boothsync-runtime-$RUNTIME_KEY.tar.gz"  # published; runtime.json is all a later build needs
}

# The line naming the .dmg's SHA-256, from latest.json
checksum_of_dist() {
  node -e 'const f=require(process.argv[1]); const { checksumLine } = require(process.argv[2]); console.log(checksumLine(f.sha256, f.url.split("/").pop()))' \
    "$BUILD/desktop/dist/latest.json" "$BUILD/desktop/scripts/write-feed.js"
}

# Test, build, check and publish main as $VERSION. STEP names what was being done when it stopped.
# Returns 1 when the commit itself is at fault (a test, the build, the engine's smoke test) and 2 when
# the world was (fetching main or its dependencies, the upload, both after their retries).
build_release() {
  local notes_json="$STATE/notes/$VERSION.json" notes_line dist_cmd="dist" dmg_sha
  RUNTIME_KEY="" RUNTIME_SHA=""
  STEP="getting main and its dependencies"
  checkout "$BUILD" || return 2
  run_tests || return 1
  STEP="getting the analysis models"
  retry 3 20 get_models || return 2
  STEP="the tests with the real models"
  model_tests || return $?
  STEP="the release notes"
  node "$BUILD/desktop/scripts/release-notes.js" "$BUILD" "$(state released)" "$NEW" "$VERSION" "$notes_json" || return 1
  cp "$notes_json" "$BUILD/desktop/src/whatsnew.json" || return 1
  notes_line=$(node -e 'const { summaryOf } = require(process.argv[2]); console.log(summaryOf(require(process.argv[1]).items))' "$notes_json" "$BUILD/desktop/scripts/release-notes.js") || return 1
  NOTES_MD=$(node -e 'const n=require(process.argv[1]); console.log(n.items.map((x) => "- " + x).join("\n"))' "$notes_json") || return 1
  if [[ "${BOOTHSYNC_RUNTIME_PACK:-1}" != "0" ]]; then
    STEP="the runtime pack's key"
    RUNTIME_KEY=$(cd "$BUILD/desktop" && node scripts/runtime-pack.js key) || return 1
    STEP="looking for runtime pack $RUNTIME_KEY"
    retry 3 20 fetch_runtime_manifest || return 2
    dist_cmd="dist:runtime"
  fi
  STEP="the build (npm run $dist_cmd: the installer, the frozen engine's smoke test, and opening the packed app)"
  (cd "$BUILD/desktop" && BOOTHSYNC_VERSION="$VERSION" npm run "$dist_cmd") || return 1
  if [[ -n "$RUNTIME_KEY" ]]; then  # what the installer just built names, kept: upload_runtime may replace runtime.json
    RUNTIME_SHA=$(node -e 'console.log(require(process.argv[1]).sha256)' "$BUILD/desktop/build/runtime/$RUNTIME_KEY/runtime.json") || return 1
  fi
  STEP="latest.json"
  (cd "$BUILD/desktop" && BOOTHSYNC_VERSION="$VERSION" node scripts/write-feed.js "https://github.com/$FEED_DOWNLOADS/releases/download/v$VERSION/" "$notes_line") || return 1
  node -e 'const fs=require("fs"); const f=process.argv[1]; const j=JSON.parse(fs.readFileSync(f)); j.items=require(process.argv[2]).items; fs.writeFileSync(f, JSON.stringify(j, null, 2)+"\n")' "$BUILD/desktop/dist/latest.json" "$notes_json" || return 1
  # the .dmg's SHA-256 (latest.json has it for the download page) ends the release's notes, here and in the main repo
  dmg_sha=$(checksum_of_dist) || return 1
  echo "$dmg_sha" >"$STATE/notes/$VERSION.sha256"
  NOTES_MD="$NOTES_MD"$'\n\n'"$dmg_sha"
  if [[ -n "$RUNTIME_KEY" ]]; then
    STEP="the runtime pack's upload"
    retry 3 30 upload_runtime || return 2
  fi
  STEP="the upload"
  retry 3 30 upload_release || return 2
  if dmg_sha=$(checksum_of_dist); then echo "$dmg_sha" >"$STATE/notes/$VERSION.sha256"; fi  # what is really out
  # what the website is published from, kept so a publish that fails can be tried again on a later run
  STEP="keeping the website's files"
  rm -rf "$STATE/site.new" && cp -R "$BUILD/site" "$STATE/site.new" && cp "$BUILD/desktop/dist/latest.json" "$STATE/site.new/latest.json" \
    && rm -rf "$STATE/site" && mv "$STATE/site.new" "$STATE/site" || say "the website's files weren't kept (the installer is out)"
  STEP=""
}

# The main repo's release: same version and notes, tagged on the built commit, linking the download.
source_release() {
  local version="$1" sha="$2" notes="$STATE/notes/$1.json" md
  [[ -f "$notes" ]] || return 0  # nothing to say (a release from before notes were kept)
  md=$(node -e 'const n=require(process.argv[1]); console.log(n.items.map((x) => "- " + x).join("\n"))' "$notes") || return 1
  if [[ -s "$STATE/notes/$version.sha256" ]]; then md="$md"$'\n\n'"$(cat "$STATE/notes/$version.sha256")"; fi
  if gh release view "v$version" --repo "$SOURCE" >/dev/null 2>&1; then
    gh release delete "v$version" --repo "$SOURCE" --yes --cleanup-tag || return 1
  fi
  gh release create "v$version" --repo "$SOURCE" --target "$sha" --title "BoothSync $version" --latest \
    --notes "$md"$'\n\n'"**Download:** [BoothSync-$version-arm64.dmg](https://github.com/$RELEASES/releases/download/v$version/BoothSync-$version-arm64.dmg)" >/dev/null
}

# The website's images: this release's engine and screens on the demo copy (never ~/.boothsync), shot by
# scripts/capture-site.js, then copied into the page's shots/. Without a demo copy, the images in site/ stand.
capture_site() {
  [[ -f "$ROOT/demo.json" ]] || return 0
  local pid port="$CAPTURE_PORT" ok=1
  pid=$(node -e 'console.log(require(process.argv[1]).project)' "$ROOT/demo.json") || return 1
  if curl -fs --max-time 2 "http://127.0.0.1:$port/api/health" >/dev/null; then
    say "port $port already has an engine on it: set BOOTHSYNC_CAPTURE_PORT to a free one"
    return 1
  fi
  (cd "$BUILD/engine" && BOOTHSYNC_HOME="$ROOT/demo" BOOTHSYNC_PORT="$port" BOOTHSYNC_UI_DIST="$BUILD/ui/dist" \
     exec .venv/bin/python -m uvicorn --app-dir src boothsync.app:create_app --factory --host 127.0.0.1 --port "$port") >"$ROOT/demo-engine.log" 2>&1 &
  CAPTURE_EPID=$!
  for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:$port/api/health" >/dev/null && ok=0 && break; sleep 1; done
  if [[ $ok -eq 0 ]]; then
    # into a folder of their own first: the page gets the new images only when all of them were taken
    rm -rf "$ROOT/shots.new"
    (cd "$BUILD/desktop" && npx electron scripts/capture-site.js "http://127.0.0.1:$port" "$pid" "$ROOT/shots.new") || ok=1
  fi
  kill "$CAPTURE_EPID" 2>/dev/null; wait "$CAPTURE_EPID" 2>/dev/null
  CAPTURE_EPID=""
  if [[ $ok -eq 0 ]]; then rsync -a "$ROOT/shots.new/" "$PAGES/docs/shots/" || ok=1; fi
  rm -rf "$ROOT/shots.new"
  return $ok
}

# The download page: the released site/ and its latest.json (state/site) into the releases repo's docs/,
# which GitHub Pages serves. The images in docs/shots are the last ones taken from the app: they stay,
# files the page newly needs are filled in from main's copies, and they are taken again only when the
# screens (ui/) or the capture changed since they were last taken. Only a change is committed.
publish_site() {
  local released="$1" version="$2"
  if [[ ! -d "$STATE/site" ]]; then
    # a release made before its website files were kept (state/site): the site/ of the commit it was
    # built from, and the latest.json published with it
    rm -rf "$STATE/site.new" && mkdir -p "$STATE/site.new" \
      && git -C "$BUILD" archive "$released" site | tar -x -C "$STATE/site.new" --strip-components 1 \
      && retry 3 20 gh release download "v$version" --repo "$RELEASES" --pattern latest.json --dir "$STATE/site.new" --clobber \
      && mv "$STATE/site.new" "$STATE/site" \
      || { rm -rf "$STATE/site.new"; say "the website's files for $version couldn't be gathered"; return 1; }
  fi
  if [[ ! -d "$PAGES/.git" ]]; then retry 3 20 git clone -q "https://github.com/$RELEASES.git" "$PAGES" || return 1; fi
  retry 3 20 git -C "$PAGES" pull -q --ff-only || return 1
  mkdir -p "$PAGES/docs/shots" || return 1
  rsync -a --checksum --delete --exclude .nojekyll --exclude shots/ "$STATE/site/" "$PAGES/docs/" || return 1  # by content: a latest.json of the same size and second is still new
  rsync -a --ignore-existing "$STATE/site/shots/" "$PAGES/docs/shots/" || return 1
  touch "$PAGES/docs/.nojekyll" || return 1
  if [[ ! -f "$ROOT/demo.json" ]]; then
    : # no demo copy: main's images stand
  elif [[ "$(git -C "$BUILD" rev-parse HEAD 2>/dev/null)" != "$released" ]]; then
    say "the website's images stay as they are (the build copy has moved on from $version)"
  elif shots_stale "$BUILD" "$(state shots-taken)" "$released" || [[ "$ROOT/demo.json" -nt "$STATE/shots-taken" ]]; then
    if capture_site; then echo "$released" >"$STATE/shots-taken"; else say "the website's images weren't retaken (the last ones stand)"; fi
  else
    say "the website's images stay as they are (the screens haven't changed since they were taken)"
  fi
  git -C "$PAGES" add -A docs || return 1
  if ! git -C "$PAGES" diff --cached --quiet; then
    git -C "$PAGES" commit -q -m "Website for BoothSync $version" || return 1
  fi
  # also sends a commit an earlier run made but couldn't push
  retry 3 20 git -C "$PAGES" push -q origin HEAD
}

# own_token <file>: sign this run in to GitHub with the release's own token, when the Mac has one. The file holds a
# fine-grained token that can only write contents on the two repos, so a release can do far less than the account's
# login. gh reads GH_TOKEN; git is told to ask gh, and not the keychain, for github.com. Without the file nothing
# changes (returns 1): the Mac's own login is used, as before. A file others can read, or an empty one, is refused
# (returns 2): better no release than a token that leaked. The token itself is never printed.
own_token() {
  local file="$1" mode token
  [[ -e "$file" ]] || return 1
  # GNU's stat first: on Linux `stat -f` means something else and succeeds
  mode=$(stat -c '%a' "$file" 2>/dev/null || stat -f '%Lp' "$file" 2>/dev/null)
  if [[ "$mode" != "600" && "$mode" != "400" ]]; then
    echo "the token file can be read by others (mode $mode): chmod 600 $file"; return 2
  fi
  token=$(head -n 1 "$file" | tr -d '[:space:]')
  if [[ -z "$token" ]]; then echo "the token file is empty: $file"; return 2; fi
  export GH_TOKEN="$token"
  # an empty helper first drops the keychain's saved login for this host; the second asks gh, which reads GH_TOKEN
  export GIT_CONFIG_COUNT=2
  export GIT_CONFIG_KEY_0="credential.https://github.com.helper" GIT_CONFIG_VALUE_0=""
  export GIT_CONFIG_KEY_1="credential.https://github.com.helper" GIT_CONFIG_VALUE_1="!gh auth git-credential"
  export GIT_TERMINAL_PROMPT=0
  return 0
}

# the tests (desktop/test/release-auto.test.js) load the functions above and stop here: nothing below runs
if [[ "${BOOTHSYNC_AUTO_RELEASE_LIB:-}" == "1" ]]; then return 0 2>/dev/null || exit 0; fi

mkdir -p "$STATE"
rotate_log "$LOG" "$LOG_MAX_BYTES"
exec >>"$LOG" 2>&1

# one run at a time (a release takes several minutes; launchd starts the next tick regardless)
if ! mkdir "$STATE/lock" 2>/dev/null; then
  if lock_live "$STATE/lock" "$(date +%s)" $((MAX_RUN + 600)); then exit 0; fi
  say "the last run ended without giving its lock back: going on"
  rm -rf "$STATE/lock" && mkdir "$STATE/lock" || exit 0
fi
date +%s >"$STATE/lock/at"
echo $$ >"$STATE/lock/pid"
# a Mac that sleeps mid-run fails the tests on timeouts (0.1.527 did): stay awake while this run lives
if command -v caffeinate >/dev/null 2>&1; then caffeinate -i -s -w $$ & fi
cleanup() {
  # the demo engine never outlives this run, however it ends
  if [[ -n "$CAPTURE_EPID" ]]; then kill "$CAPTURE_EPID" 2>/dev/null; wait "$CAPTURE_EPID" 2>/dev/null; fi
  if [[ -n "$WATCH_PID" ]]; then kill "$WATCH_PID" 2>/dev/null; fi
  if [[ "$(cat "$UPDATING" 2>/dev/null)" == "$$" ]]; then rm -f "$UPDATING"; fi
  rm -rf "$STATE/lock"
}
trap cleanup EXIT
# ended by watch_run (or by hand): said, and tried again on the next runs a few times, as any failure that isn't the commit's
stopped_part_way() {
  trap '' TERM
  say "this run was ended part way${STEP:+, at: $STEP}"
  if [[ -n "$RELEASING" ]] && ! try_later "$STATE/try-later" "$NEW" 4; then echo "$NEW" >"$STATE/failed"; fi
  notify "BoothSync's release was stopped" "It took too long${STEP:+ at $STEP}. See ~/.boothsync-release/auto-release.log"
  exit 1
}
trap stopped_part_way TERM
watch_run $$ "$MAX_RUN" &
WATCH_PID=$!

[[ -d "$BUILD" && -d "$APPDIR" ]] || { say "not set up: run desktop/scripts/setup-auto-release.sh"; exit 1; }

# not in $(...): a subshell would keep the token to itself
own_token "$TOKEN_FILE" >"$STATE/token-said"; case $? in
  0) : ;;                                   # its own token, for gh and git alike
  1) : ;;                                   # none: this Mac's GitHub login, as before
  *) say "$(cat "$STATE/token-said")"
     notify "BoothSync's release didn't run" "Its GitHub token file needs fixing. See ~/.boothsync-release/auto-release.log"; exit 1 ;;
esac

git -C "$BUILD" fetch -q origin main || { say "fetch failed (offline?)"; exit 0; }
NEW=$(git -C "$BUILD" rev-parse origin/main)
VERSION=$(version_of "$NEW")

if needs_migration; then
  migrate_state "$(version_of "$(state released)")" "$(live_site_version)" "$(source_has_release "$(version_of "$(state released)")")"
fi

# ---- 1. the shared installer ---------------------------------------------------------------------------
WHY=$(release_due "$NEW" "$(state released)" "$(state failed)" "$(state released-at)" "$(date +%s)" "$RELEASE_EVERY_HOURS" "$FORCE")
if [[ "$WHY" == "due" ]]; then
  say "release $VERSION from $NEW${FORCE:+ ($FORCE)}"
  RELEASING=1
  NOTES_MD=""
  build_release
  BUILT=$?
  RELEASING=""
  if [[ $BUILT -eq 0 ]]; then
    echo "$NEW" >"$STATE/released"; date +%s >"$STATE/released-at"
    rm -f "$STATE/failed" "$STATE/try-later" "$STATE/source-released" "$STATE/site-published" "$STATE/waiting"
    rm -f "$BUILD"/desktop/dist/BoothSync-*.dmg "$BUILD"/desktop/dist/*.blockmap  # published: no need to keep 500 MB around
    say "released $VERSION"
    notify "BoothSync $VERSION is out" "The installer is published."
  elif [[ $BUILT -eq 2 ]] && try_later "$STATE/try-later" "$NEW" 4; then
    # not the commit's fault: nothing is marked failed, the next run (15 minutes) starts again
    say "release $VERSION stopped at: $STEP (after its retries); trying again on the next run"
  else
    echo "$NEW" >"$STATE/failed"
    say "release $VERSION FAILED at: $STEP"
    notify "BoothSync $VERSION wasn't released" "Stopped at $STEP. See ~/.boothsync-release/auto-release.log"
  fi
elif [[ "$WHY" == "already-out" ]]; then
  say "$VERSION is already out, and a published version is never replaced: merge something to release again"
elif [[ "$WHY" == wait:* && "$(state waiting)" != "$NEW" ]]; then
  # said once per commit, not every 15 minutes
  say "main is at $VERSION; it goes out in about $(( (${WHY#wait:} + 3599) / 3600 )) h (one release every $RELEASE_EVERY_HOURS h; --force releases now)"
  echo "$NEW" >"$STATE/waiting"
fi

# ---- 1b. what follows a release, each tried again on every run until it has gone through ----------------
RELEASED=$(state released)
STEP="the main repo's release and the website"
if [[ -n "$RELEASED" ]]; then
  RELEASED_VERSION=$(version_of "$RELEASED")
  if [[ "$(state source-released)" != "$RELEASED" ]]; then
    if retry 3 30 source_release "$RELEASED_VERSION" "$RELEASED"; then
      echo "$RELEASED" >"$STATE/source-released"
    else
      say "the main repo's release of $RELEASED_VERSION FAILED (the installer is out; tried again next run)"
    fi
  fi
  if [[ "$(state site-published)" != "$RELEASED" ]]; then
    if publish_site "$RELEASED" "$RELEASED_VERSION"; then
      echo "$RELEASED" >"$STATE/site-published"
      say "the download page is on $RELEASED_VERSION"
    else
      say "the download page didn't update (the installer is out; tried again next run)"
    fi
  fi
fi

# ---- 2. this Mac's BoothSync ----------------------------------------------------------------------------
# what's installed is recorded when it's installed (the copy itself may already sit on main: a fresh setup)
if [[ "$FORCE" == "--force" || ( "$(state app-installed)" != "$NEW" && "$(state app-failed)" != "$NEW" ) ]]; then
  STEP="this Mac's BoothSync"
  # said before looking: BoothSync opened from here on waits for the update, one opened before is seen
  mkdir -p "$(dirname "$UPDATING")" && echo $$ >"$UPDATING"
  if pgrep -qf "BoothSync.app/Contents/MacOS/BoothSync"; then
    say "BoothSync is open: it moves to $VERSION once it's closed"
  elif [[ "$(state failed)" == "$NEW" ]]; then
    say "this Mac's BoothSync stays as it is: $VERSION didn't pass its checks"
    echo "$NEW" >"$STATE/app-failed"
  elif ! checkout "$APPDIR"; then
    # half moved (new code, old libraries): not left that way for want of a network
    if try_later "$STATE/app-later" "$NEW" 4; then
      say "updating this Mac's BoothSync to $VERSION stopped (after its retries); trying again on the next run"
    else
      echo "$NEW" >"$STATE/app-failed"
      say "updating this Mac's BoothSync to $VERSION FAILED"
      notify "BoothSync didn't update" "See ~/.boothsync-release/auto-release.log"
    fi
  elif { [[ ! -f "$STATE/notes/$VERSION.json" ]] || cp "$STATE/notes/$VERSION.json" "$APPDIR/desktop/src/whatsnew.json"; } \
       && (cd "$APPDIR/desktop" && BOOTHSYNC_VERSION="$VERSION" npm run install-local); then
    echo "$NEW" >"$STATE/app-installed"; rm -f "$STATE/app-failed" "$STATE/app-later"
    say "this Mac's BoothSync is on $VERSION"
    notify "BoothSync updated to $VERSION" "Open it as usual."
  else
    echo "$NEW" >"$STATE/app-failed"
    say "updating this Mac's BoothSync to $VERSION FAILED"
    notify "BoothSync didn't update" "See ~/.boothsync-release/auto-release.log"
  fi
  rm -f "$UPDATING"
fi
STEP=""

# launchd runs ~/.boothsync-release/auto-release.sh, a copy: the next run uses main's version of this script, read
# straight from main (the build copy only moves when a release is built), checked to be a script bash can
# read, and moved into place as a new file (never this one rewritten while bash still reads it).
if git -C "$BUILD" show "$NEW:desktop/scripts/auto-release.sh" >"$ROOT/auto-release.sh.new" 2>/dev/null \
   && [[ -s "$ROOT/auto-release.sh.new" ]] && bash -n "$ROOT/auto-release.sh.new"; then
  chmod +x "$ROOT/auto-release.sh.new" && mv -f "$ROOT/auto-release.sh.new" "$ROOT/auto-release.sh"
else
  rm -f "$ROOT/auto-release.sh.new"
  say "main's auto-release.sh couldn't be read: this one stays"
fi

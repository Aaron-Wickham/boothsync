#!/bin/bash
# Keeps MultiCut on main, on this Mac and for everyone else. launchd runs it every 15 minutes
# (scripts/setup-auto-release.sh); `npm run auto-release` runs it now (`-- --force` builds again).
#
#   1. The shared installer. When main has moved since the last release, a clean copy of main
#      (~/.multicut/build) builds the .dmg numbered 0.1.<commits on main> and publishes it, with
#      latest.json, as a release of the public repo below. Every shared copy's update check reads that
#      latest.json (package.json "updateFeed"), and so can the download page (site/). The same release,
#      with the same notes, goes to the main repo too, tagged on the commit it was built from, and the
#      notes are the app's What's New (src/whatsnew.json, written into the build): one set of notes,
#      three places (scripts/release-notes.js). The download page (site/) is published from the
#      releases repo's docs/ folder (GitHub Pages) with this release's latest.json beside it, and its
#      product images taken fresh from this release's app on a copy of a real set (~/.multicut/demo,
#      made by setup-auto-release.sh --demo; scripts/capture-site.js).
#   2. This Mac's MultiCut. ~/Applications/MultiCut.app runs from its own clean copy of main
#      (~/.multicut/app), never from the folder code is written in, so it never runs half-done work.
#      That copy moves to the new main only while MultiCut is closed: replacing the code under a
#      running engine would break it mid-session.
#
# Nothing here touches ~/.setcut (your projects) or the folder you work in. A build that fails is not
# tried again until main moves (or --force); a notification says what happened, the log has the rest.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin"

RELEASES="Aaron-Wickham/multicut-releases"  # public: the installers people download
SOURCE="Aaron-Wickham/multicut"              # private: the same release, tagged on the commit it was built from
ROOT="$HOME/.multicut"
BUILD="$ROOT/build"
APPDIR="$ROOT/app"
PAGES="$ROOT/pages"   # a clone of the releases repo: its docs/ is the download page (GitHub Pages)
STATE="$ROOT/state"
LOG="$ROOT/auto-release.log"
FORCE="${1:-}"
mkdir -p "$STATE"
exec >>"$LOG" 2>&1

say() { echo "[$(date '+%F %T')] $*"; }
notify() { osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1 || true; }

# one run at a time (a release takes several minutes; launchd starts the next tick regardless)
if ! mkdir "$STATE/lock" 2>/dev/null; then
  pid=$(cat "$STATE/lock/pid" 2>/dev/null || true)
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then exit 0; fi
  rm -rf "$STATE/lock" && mkdir "$STATE/lock" || exit 0
fi
echo $$ >"$STATE/lock/pid"
trap 'rm -rf "$STATE/lock"' EXIT

[[ -d "$BUILD" && -d "$APPDIR" ]] || { say "not set up: run desktop/scripts/setup-auto-release.sh"; exit 1; }

git -C "$BUILD" fetch -q origin main || { say "fetch failed (offline?)"; exit 0; }
NEW=$(git -C "$BUILD" rev-parse origin/main)
COUNT=$(git -C "$BUILD" rev-list --count "$NEW")
VERSION="0.1.$COUNT"

# Move a clean copy to `NEW` and bring its engine environment and node modules up to date.
checkout() {
  local dir=$1
  git -C "$dir" fetch -q origin main || return 1  # each copy is its own clone: it needs main's commits too
  # -f: a clean copy is never edited by hand, so a stray file in it (a leftover from a test) never blocks a release
  git -C "$dir" checkout -q -f --detach "$NEW" && git -C "$dir" reset -q --hard "$NEW" && git -C "$dir" clean -qfd -e build/ || return 1
  (cd "$dir/engine" && uv sync --frozen -q) || return 1
  local mod
  for mod in ui desktop; do
    local lock="$dir/$mod/package-lock.json" stamp="$dir/$mod/node_modules/.lock-sha"
    local sha; sha=$(shasum "$lock" | cut -d' ' -f1)
    if [[ ! -d "$dir/$mod/node_modules" || "$(cat "$stamp" 2>/dev/null)" != "$sha" ]]; then
      (cd "$dir/$mod" && npm ci --no-audit --no-fund --loglevel=error) || return 1
      echo "$sha" >"$stamp"
    fi
  done
}

# The website's images: this release's engine and screens on the demo copy (never ~/.setcut), shot by
# scripts/capture-site.js into the page's shots/. Without a demo copy, the images in site/ stand.
capture_site() {
  [[ -f "$ROOT/demo.json" ]] || return 0
  local pid port=8798 epid ok=1
  pid=$(node -e 'console.log(require(process.argv[1]).project)' "$ROOT/demo.json") || return 1
  (cd "$BUILD/engine" && SETCUT_HOME="$ROOT/demo" SETCUT_PORT=$port SETCUT_UI_DIST="$BUILD/ui/dist" \
     exec .venv/bin/python -m uvicorn --app-dir src setcut.app:create_app --factory --host 127.0.0.1 --port $port) >"$ROOT/demo-engine.log" 2>&1 &
  epid=$!
  for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:$port/api/health" >/dev/null && ok=0 && break; sleep 1; done
  if [[ $ok -eq 0 ]]; then
    (cd "$BUILD/desktop" && npx electron scripts/capture-site.js "http://127.0.0.1:$port" "$pid" "$PAGES/docs/shots") || ok=1
  fi
  kill "$epid" 2>/dev/null; wait "$epid" 2>/dev/null
  return $ok
}

# The download page: main's site/ and this release's latest.json into the releases repo's docs/, which
# GitHub Pages serves, with fresh images (capture_site). Only a change is committed.
publish_site() {
  if [[ ! -d "$PAGES/.git" ]]; then git clone -q "https://github.com/$RELEASES.git" "$PAGES" || return 1; fi
  git -C "$PAGES" pull -q --ff-only || return 1
  rsync -a --delete --exclude latest.json --exclude .nojekyll "$BUILD/site/" "$PAGES/docs/" || return 1
  cp "$BUILD/desktop/dist/latest.json" "$PAGES/docs/latest.json" && touch "$PAGES/docs/.nojekyll" || return 1
  capture_site || say "the website's images weren't retaken (the last ones stand)"
  git -C "$PAGES" add -A docs
  git -C "$PAGES" diff --cached --quiet && return 0
  git -C "$PAGES" commit -q -m "Website for MultiCut $VERSION" && git -C "$PAGES" push -q
}

# ---- 1. the shared installer ---------------------------------------------------------------------------
if [[ "$FORCE" == "--force" || ( "$(cat "$STATE/released" 2>/dev/null)" != "$NEW" && "$(cat "$STATE/failed" 2>/dev/null)" != "$NEW" ) ]]; then
  say "release $VERSION from $NEW"
  NOTES_JSON="$STATE/notes/$VERSION.json"
  DMG_URL="https://github.com/$RELEASES/releases/download/v$VERSION/MultiCut-$VERSION-arm64.dmg"
  if checkout "$BUILD" \
     && node "$BUILD/desktop/scripts/release-notes.js" "$BUILD" "$(cat "$STATE/released" 2>/dev/null)" "$NEW" "$VERSION" "$NOTES_JSON" \
     && cp "$NOTES_JSON" "$BUILD/desktop/src/whatsnew.json" \
     && NOTES_LINE=$(node -e 'const n=require(process.argv[1]); console.log(n.items.join("; ").slice(0, 300))' "$NOTES_JSON") \
     && NOTES_MD=$(node -e 'const n=require(process.argv[1]); console.log(n.items.map((x) => "- " + x).join("\n"))' "$NOTES_JSON") \
     && (cd "$BUILD/desktop" && MULTICUT_VERSION="$VERSION" npm run dist) \
     && (cd "$BUILD/desktop" && MULTICUT_VERSION="$VERSION" node scripts/write-feed.js "https://github.com/$RELEASES/releases/download/v$VERSION/" "$NOTES_LINE") \
     && node -e 'const fs=require("fs"); const f=process.argv[1]; const j=JSON.parse(fs.readFileSync(f)); j.items=require(process.argv[2]).items; fs.writeFileSync(f, JSON.stringify(j, null, 2)+"\n")' "$BUILD/desktop/dist/latest.json" "$NOTES_JSON" \
     && { gh release view "v$VERSION" --repo "$RELEASES" >/dev/null 2>&1 && gh release delete "v$VERSION" --repo "$RELEASES" --yes --cleanup-tag; true; } \
     && gh release create "v$VERSION" --repo "$RELEASES" --title "MultiCut $VERSION" --notes "$NOTES_MD" --latest \
          "$BUILD/desktop/dist/MultiCut-$VERSION-arm64.dmg" "$BUILD/desktop/dist/latest.json"; then
    echo "$NEW" >"$STATE/released"; rm -f "$STATE/failed"
    rm -f "$BUILD"/desktop/dist/MultiCut-*.dmg "$BUILD"/desktop/dist/*.blockmap  # published: no need to keep 500 MB around
    # the main repo's release: same version and notes, tagged on the built commit, linking the download
    { gh release view "v$VERSION" --repo "$SOURCE" >/dev/null 2>&1 && gh release delete "v$VERSION" --repo "$SOURCE" --yes --cleanup-tag; true; }
    gh release create "v$VERSION" --repo "$SOURCE" --target "$NEW" --title "MultiCut $VERSION" --latest \
      --notes "$NOTES_MD"$'\n\n'"**Download:** [MultiCut-$VERSION-arm64.dmg]($DMG_URL)" >/dev/null \
      || say "the main repo's release of $VERSION FAILED (the installer is out)"
    publish_site || say "the download page didn't update (the installer is out)"
    say "released $VERSION"
    notify "MultiCut $VERSION is out" "The installer is published."
  else
    echo "$NEW" >"$STATE/failed"
    say "release $VERSION FAILED"
    notify "MultiCut installer didn't build" "Version $VERSION. See ~/.multicut/auto-release.log"
  fi
fi

# ---- 2. this Mac's MultiCut ----------------------------------------------------------------------------
# what's installed is recorded when it's installed (the copy itself may already sit on main: a fresh setup)
if [[ "$FORCE" == "--force" || ( "$(cat "$STATE/app-installed" 2>/dev/null)" != "$NEW" && "$(cat "$STATE/app-failed" 2>/dev/null)" != "$NEW" ) ]]; then
  if pgrep -qf "MultiCut.app/Contents/MacOS/MultiCut"; then
    say "MultiCut is open: it moves to $VERSION once it's closed"
  elif checkout "$APPDIR" \
       && { [[ ! -f "$STATE/notes/$VERSION.json" ]] || cp "$STATE/notes/$VERSION.json" "$APPDIR/desktop/src/whatsnew.json"; } \
       && (cd "$APPDIR/desktop" && MULTICUT_VERSION="$VERSION" npm run install-local); then
    echo "$NEW" >"$STATE/app-installed"; rm -f "$STATE/app-failed"
    say "this Mac's MultiCut is on $VERSION"
    notify "MultiCut updated to $VERSION" "Open it as usual."
  else
    echo "$NEW" >"$STATE/app-failed"
    say "updating this Mac's MultiCut to $VERSION FAILED"
    notify "MultiCut didn't update" "See ~/.multicut/auto-release.log"
  fi
fi

# launchd runs ~/.multicut/auto-release.sh, a copy: the next run uses main's version of this script
# (a new file moved into place, never this one rewritten while bash still reads it)
cp "$BUILD/desktop/scripts/auto-release.sh" "$ROOT/auto-release.sh.new" && chmod +x "$ROOT/auto-release.sh.new" \
  && mv -f "$ROOT/auto-release.sh.new" "$ROOT/auto-release.sh"

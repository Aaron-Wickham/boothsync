#!/bin/bash
# Takes a bad release back: the update check and the download page go to the version before it. Its files stay on
# GitHub (marked as a pre-release), and copies already installed stay as they are until a newer version comes out: merge
# the fix, then `npm run auto-release -- --force`.
#   npm run pull-release -- 1.0.30          says what it would do, and does nothing
#   npm run pull-release -- 1.0.30 --yes    does it
set -euo pipefail
RELEASES="Aaron-Wickham/boothsync-releases"
SOURCE="Aaron-Wickham/boothsync"
BAD="${1:-}"
YES="${2:-}"
[[ "$BAD" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "which version? npm run pull-release -- 1.0.30 [--yes]" >&2; exit 2; }

LIST="$(gh release list --repo "$RELEASES" --limit 100 --json tagName,isDraft,isPrerelease)"
BEFORE="$(node -e '
  const [list, bad] = [JSON.parse(process.argv[1]), process.argv[2]];
  const parts = (v) => v.split(".").map(Number);
  const by = (a, b) => parts(a).reduce((d, n, i) => d || n - parts(b)[i], 0);
  if (!list.some((r) => r.tagName === "v" + bad)) process.exit(1);
  const good = list.filter((r) => !r.isDraft && !r.isPrerelease && /^v\d+\.\d+\.\d+$/.test(r.tagName)).map((r) => r.tagName.slice(1));
  console.log(good.filter((v) => by(v, bad) < 0).sort(by).pop() || "");
' "$LIST" "$BAD")" || { echo "there is no release $BAD" >&2; exit 1; }
[[ -n "$BEFORE" ]] || { echo "there is no version before $BAD to go back to" >&2; exit 1; }

LIVE="$(gh release view --repo "$RELEASES" --json tagName -q .tagName)"
[[ "$LIVE" == "v$BAD" ]] || { echo "$BAD isn't the version people are offered: that is ${LIVE#v}" >&2; exit 1; }

echo "BoothSync $BAD comes back; people are offered $BEFORE again:"
echo "  1. $RELEASES: $BEFORE is the latest release, $BAD a pre-release (the update check follows)"
echo "  2. the download page's latest.json is $BEFORE's"
echo "  3. $SOURCE: the same, for its release of $BAD"
if [[ "$YES" != "--yes" ]]; then echo "Nothing was done. Add --yes to do it."; exit 0; fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/boothsync-pull.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
gh release edit "v$BEFORE" --repo "$RELEASES" --latest
gh release edit "v$BAD" --repo "$RELEASES" --prerelease
git clone -q --depth 1 "https://github.com/$RELEASES.git" "$WORK/pages"
gh release download "v$BEFORE" --repo "$RELEASES" --pattern latest.json --dir "$WORK/pages/docs" --clobber
if ! git -C "$WORK/pages" diff --quiet; then
  git -C "$WORK/pages" commit -qam "Website back to BoothSync $BEFORE"
  git -C "$WORK/pages" push -q origin HEAD
fi
if gh release view "v$BAD" --repo "$SOURCE" >/dev/null 2>&1; then
  gh release edit "v$BEFORE" --repo "$SOURCE" --latest || echo "$SOURCE has no release of $BEFORE" >&2
  gh release edit "v$BAD" --repo "$SOURCE" --prerelease
fi
echo "Done: people are offered $BEFORE."

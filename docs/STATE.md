# BoothSync: where it stands

Updated 2026-12-24. Read this first in any new session; update it when something below changes.

## Now
- **Rebrand to BoothSync is done** (PRs #71–#75): the app, the Python package (`boothsync`), `BOOTHSYNC_*` settings, `~/.boothsync`, and the repos `boothsync` and `boothsync-releases`. Old `SETCUT_*` and `MULTICUT_*` names still work, and `~/.setcut` is copied into `~/.boothsync` once on first run.
- **Black-and-white theme** shipped in v0.1.525: the accent is white, and the playhead has its own ring.
- Latest release: **v0.1.525** (2026-12-21).
- Releases go out by themselves from this Mac at most once a day after a merge to main (`desktop/README.md`, "the auto-release"). It lives in `~/.boothsync-release`; log: `~/.boothsync-release/auto-release.log`.

## Polish pass (from `docs/next-session-prompt.md`)
- **Round 0, done** on branch `polish/round-0-see-the-app` (local, not pushed): video shows in the Vite dev server again (`release()` in `TimelineScreen.tsx` waits until the element has really left the page), the engine environment is rebuilt, the release-note hook only acts on Bash and `create_pull_request`, and the `see-the-app` skill (`.claude/skills/see-the-app/`) starts a scratch engine on a copy of a project and screenshots every screen at 1440×900 and 1100×700.
- **Round 1, done**: the review and the round plan were given in the session; the clickable mockups are in `.scratch/round-1/boothsync-round-1-mockups.html` (ignored by git; rebuilt with `python3 build.py` there). Screens: "Your set is ready", Cuts direction A (Looks) and B (On the timeline), Clips.
- **Next**: nothing is built until Aaron picks a Cuts direction and the first round.
- One UI test (a chapter name field in the Export tests) failed once in a full run and passed on the next two: flaky, not looked into yet.

## Waiting on Aaron
- [ ] Polish pass: pick a Cuts direction (A or B) and the first round to build.
- [ ] Premiere test: open an export in Premiere (needs your Adobe sign-in).
- [ ] Bluetooth clap test, so audio-delay compensation can be turned on.
- [ ] AcoustID key + `brew install chromaprint`, only if you want online track lookup.
- [ ] Apple Developer ID, only if you want a signed app (in-place updates, audit item #35).
- [ ] Repository settings the GitHub token can't change (see the end of `docs/audit-2026-11-22.md`).

## Not verified yet
- Exports opened in Resolve or Final Cut (FCPXML, drop-frame timecode, dip to white, position keys).
- The small installer with the runtime pack, end to end. Until it is, releases ship the full installer.
- Detection was tuned on #013 only: score the next finished set with `cd engine && uv run python -m boothsync.score "<project folder>"`.

## Skipped on purpose
- Faster stem separation (cost a drop on #013).
- Mixed-tempo sets (no test set yet).

## Where to look
- `CLAUDE.md`: rules, checks, never touch `~/.boothsync` or `~/.setcut`.
- `DESIGN.md`: the screen rulebook.
- `docs/audit-2026-11-22.md`: the last full audit and everything since.
- `.claude/agents/release-check.md`: checks that a release went out right.

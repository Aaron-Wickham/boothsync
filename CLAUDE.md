# BoothSync

A Mac app that syncs, cuts and exports multicam DJ sets. `engine/` (Python, FastAPI) does the work, `ui/` (React, TypeScript) is the screens, `desktop/` (Electron) is the app and its releases, `site/` is the public download page. [README.md](README.md) has the full layout.

It was called MultiCut. Inside it is `boothsync` now (the Python package, `BOOTHSYNC_*` variables, `~/.boothsync`, `boothsync:` storage keys). The auto-release on the Mac lives in ~/.boothsync-release (agent app.boothsync.auto-release, BOOTHSYNC_* settings). The repos were renamed multicut → boothsync and multicut-releases → boothsync-releases. Never create a repo under either old name: GitHub's redirect would end, and copies of the app from before 0.1.510 would stop getting updates.

## Never touch the real projects

`~/.boothsync` holds real settings and the project list. The real projects are the folders that list names (`~/.boothsync/projects.json`), wherever they are, hidden folders of the home folder included. Never edit, delete or test against any of them.

- To run the engine, set `BOOTHSYNC_HOME` to a scratch folder and `BOOTHSYNC_PORT` to a port other than 8765. Work on a copy of a project.
- The engine tests run on a scratch `BOOTHSYNC_HOME` from start to finish, with one for each test on top, and fail if anything reaches for the real one.
- Original recordings are never changed.
- Vite must stay on port 5173: the engine refuses other origins. Point it at a scratch engine with `BOOTHSYNC_ENGINE=127.0.0.1:<port>`.

## Checks

The same ones CI runs:

```sh
cd ui && npx tsc --noEmit && npx eslint src && npx vitest run
cd engine && uv run ruff check && uv run pytest -q
cd desktop && npm test
node --test .claude/hooks/release-note.test.js
cd ui && npm run e2e   # the built UI against a scratch engine in Google Chrome, about 3 minutes
```

- `ui/src/api/types.ts` is a hand-written copy of the engine's models (`engine/src/boothsync/project/models.py`, `jobs/queue.py` and others). Change both sides together: no check catches a mismatch.
- Changing drop or song detection: run `cd engine && uv run python -m boothsync.score "<project folder>"` before and after, and report both scores.

## Screens

[DESIGN.md](DESIGN.md) is the rulebook, and it is long. Read its house rules (the top), §9 "Calm screens" and §10 "Rules (today)" for any UI change, then only the parts you need: §3–5 color, type and spacing, §6 states, §7 motion, §8 the component, §11 the screen. When the code and DESIGN.md disagree, fix one of them in the same change.

The rules broken most easily:

- No dropdowns, pick-one menus, − / + steppers or sliders for a choice. Show the choices: a segmented row for short labels, picture tiles for cameras.
- One fact per line, no explaining paragraphs on screen.
- Every label fits, with no ellipsis on a button, segment or tile. Check with very long project and camera names, at 1440×900 and 1100×700.
- Colors, sizes and timings come from `ui/src/styles/tokens.css`.
- Mock up a new or redesigned screen for approval before building it.

## Pull requests and releases

The repo is public: never commit pictures or footage of real people (the demo set in `site/shots` is the one exception), keys or private details, and expect strangers to read every pull request. `main` changes only through a pull request.

Merging to `main` releases to everyone using the app, at most once a day. Work on a branch and open a pull request.

Start every pull request description with one or more `Release note:` lines, in plain words for the people using BoothSync (no jargon). If nobody using the app would notice the change, write `Release note: none`. These lines become the release notes, the update prompt and the app's What's New. Without one, users see the pull request's title.

## Claude Code setup

`.claude/settings.json` holds the shared hooks and rules:

- `.claude/hooks/check-ui.js`: type check and lint before finishing, when `ui/` has uncommitted changes.
- `.claude/hooks/release-note.js`: stops a pull request that has no `Release note:` line.
- File edits under `~/.boothsync` are denied. Shell commands aren't covered, so the rule above still needs following.

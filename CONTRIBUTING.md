# Contributing to BoothSync

## Report a problem or ask for something

Open an issue in [boothsync-releases](https://github.com/Aaron-Wickham/boothsync-releases/issues). For a problem, say which version you have, what you did and what happened. For a security problem, see [SECURITY.md](SECURITY.md).

Never attach footage or pictures of people who haven't agreed to it. This repo and its issues are public.

## Change the code

The repo has no license yet, so ask in an issue before you start on a change.

1. Set up with [README.md](README.md#develop). Work on a copy of a project: set `BOOTHSYNC_HOME` to a scratch folder and `BOOTHSYNC_PORT` to a port other than 8765.
2. For anything on screen, read the house rules, §9 and §10 of [DESIGN.md](DESIGN.md).
3. Run the checks:

   ```sh
   cd ui && npx tsc --noEmit && npx eslint src && npx vitest run
   cd engine && uv run pytest -q
   cd desktop && npm test
   ```

4. Open a pull request to `main`. Start its description with a `Release note:` line in plain words for the people using BoothSync, or `Release note: none` if they wouldn't notice the change. A merge goes out to everyone.

Checks on a pull request from outside run once it has been approved to.

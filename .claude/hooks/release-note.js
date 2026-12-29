// PreToolUse hook: a pull request needs a "Release note:" line (or "Release note: none") in its
// description. Covers `gh pr create` and the GitHub connectors' create_pull_request tool. The line is
// read by the release's own parser, so what passes here is what a release will find.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { releaseNotesIn } = require("../../desktop/scripts/release-notes.js");

const CREATE = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*gh\s+pr\s+(?:create|new)\b/;

/** The command with what its heredocs hold blanked out, every other character where it was: a commit message or a
 * script written to a file can mention `gh pr create` without running it. One handed to a shell is run, so it stays. */
function withoutHeredocs(command) {
  const SHELL = /(?:^|[\s;&|(\/])(?:ba|z|da|k)?sh(?=[\s;&|)]|$)/;
  const START = /(?<!<)<<(?!<)(-?)[ \t]*(?:"([^"\n]+)"|'([^'\n]+)'|\\?([\w.-]+))/g;
  let out = command;
  let at; // where the last heredoc on this line ended: the next one's text starts there
  let line = -1;
  for (const m of command.matchAll(START)) {
    if (at !== undefined && m.index > line && m.index < at) continue; // inside a heredoc's text
    const eol = command.indexOf("\n", m.index);
    if (eol < 0) break;
    const from = eol === line ? at : eol + 1;
    const word = (m[2] || m[3] || m[4]).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const end = new RegExp(`^${m[1] ? "\\t*" : ""}${word}$`, "m").exec(command.slice(from));
    if (!end) continue; // no heredoc after all (a shift, 1<<2)
    line = eol;
    at = from + end.index + end[0].length + 1;
    if (SHELL.test(command.slice(command.lastIndexOf("\n", m.index) + 1, eol))) continue;
    out = out.slice(0, from) + " ".repeat(end.index) + out.slice(from + end.index);
  }
  return out;
}

/** Quotes and written-out "\n"s become line breaks: the parser wants the note at the start of a line. */
const lines = (shell) => shell.replace(/\\n|["'`]/g, "\n");
/** "none" (null) counts as an answer. */
const hasNote = (text) => {
  const notes = releaseNotesIn(text);
  return notes === null || notes.length > 0;
};

/** What to tell Claude, or null when the call is fine. */
function problem({ tool_name: tool, tool_input: input = {}, cwd = process.cwd() }) {
  const missing =
    'This pull request has no "Release note:" line. Start its description with one or more, in plain words for the people using BoothSync, or "Release note: none" if nobody using the app would notice the change.';
  // only Bash and a connector's create_pull_request are pull requests: the matcher in settings.json is not
  // anchored everywhere, and a "stop this background task" call was once refused as a pull request with no note
  if (tool !== "Bash" && !/__create_pull_request$/.test(String(tool))) return null;
  if (tool !== "Bash") {
    if (input.repo && !["multicut", "boothsync"].includes(input.repo.toLowerCase())) return null;
    return hasNote(input.body) ? null : missing;
  }

  const command = String(input.command || "");
  const bare = withoutHeredocs(command);
  const found = CREATE.exec(bare);
  if (!found) return null;
  const call = command.slice(found.index);
  const options = bare.slice(found.index);
  if (/\s--help\b/.test(options)) return null;
  const repo = /\s(?:-R|--repo)[\s=]+["']?([^\s"']+)/.exec(options);
  if (repo && !/\/(multicut|boothsync)$/i.test(repo[1])) return null;
  if (hasNote(lines(call))) return null;

  const file = /\s(?:-F|--body-file)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(options);
  if (!file) return missing;
  const name = (file[1] || file[2] || file[3]).replace(/^~(?=\/)/, os.homedir());
  try {
    return hasNote(fs.readFileSync(path.resolve(cwd, name), "utf8")) ? null : missing;
  } catch {
    // the same command may write the file first
    return hasNote(lines(command))
      ? null
      : `Couldn't read ${name} to check for a "Release note:" line. Write the description to a file first, then pass its full path.`;
  }
}

const reason = problem(JSON.parse(fs.readFileSync(0, "utf8")));
if (reason) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
    }),
  );
}

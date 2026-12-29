// node --test .claude/hooks/release-note.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/** Whether the hook stops this shell command. */
const stopped = (command) => {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: __dirname });
  const run = spawnSync(process.execPath, [path.join(__dirname, "release-note.js")], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.includes('"deny"');
};

test("a pull request needs its line, and has it in a heredoc too", () => {
  assert.ok(stopped("gh pr create --title x --body y"));
  assert.ok(stopped("git push && gh pr create --fill"));
  assert.ok(stopped("gh pr create --body \"$(cat <<'EOF'\nWhat changed. See --help.\nEOF\n)\""));
  assert.ok(!stopped("gh pr create --body \"$(cat <<'EOF'\nRelease note: none\n\nWhat changed.\nEOF\n)\""));
  assert.ok(!stopped("gh pr create --body-file - <<EOF\nRelease note: Cuts are calmer.\nEOF"));
});

test("a heredoc that only mentions it is no pull request", () => {
  assert.ok(!stopped("git commit -F - <<'EOF'\nHook: a fix\n\ngh pr create is let through\nEOF"));
  assert.ok(!stopped("cat > notes.sh <<-EOF && ls\n\tgh pr create --fill\n\tEOF\necho done"));
  assert.ok(!stopped("cat <<A <<B\ngh pr create\nA\ngh pr create\nB"));
});

test("one that is run, or comes after a heredoc, still is", () => {
  assert.ok(stopped("bash <<EOF\ngh pr create --fill\nEOF"));
  assert.ok(stopped("cat <<EOF | sh\ngh pr create --fill\nEOF"));
  assert.ok(stopped("cat > body.txt <<EOF\nWhat changed.\nEOF\ngh pr create --body-file body.txt"));
  assert.ok(stopped("cat <<'END OF IT'\nx\nEND OF IT\ngh pr create --fill"));
  assert.ok(stopped("echo $((1<<2))\ngh pr create --fill"));
});

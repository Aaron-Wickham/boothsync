// Stop hook: when ui/ has uncommitted changes, type-check and lint it before Claude finishes.
// Errors send Claude back to fix them once; if they are still there the next time, it may stop and the
// user is told. Runs at the end of a turn, not after each edit: half-made changes always have errors.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const MAX_CHARS = 6000;
const ui = path.join(__dirname, "..", "..", "ui");
const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const say = (out) => console.log(JSON.stringify(out));

const changed = spawnSync("git", ["status", "--porcelain", "--", "."], { cwd: ui, encoding: "utf8" });
if (changed.status === 0 && !changed.stdout.trim()) process.exit(0);

const bin = (name) => path.join(ui, "node_modules", ".bin", name);
if (!fs.existsSync(bin("tsc")) || !fs.existsSync(bin("eslint"))) {
  say({ systemMessage: "UI checks skipped: run `npm ci` in ui/ first." });
  process.exit(0);
}

const failures = [];
for (const [name, args] of [["tsc", ["--noEmit"]], ["eslint", ["--quiet", "src"]]]) {
  const r = spawnSync(bin(name), args, { cwd: ui, encoding: "utf8" });
  if (r.status !== 0) failures.push(`${name}:\n${`${r.stdout || ""}${r.stderr || ""}${r.error || ""}`.trim()}`);
}

if (failures.length) {
  if (input.stop_hook_active) say({ systemMessage: "UI type check or lint is still failing." });
  else say({ decision: "block", reason: `The UI checks fail. Fix these before finishing:\n\n${failures.join("\n\n").slice(0, MAX_CHARS)}` });
}

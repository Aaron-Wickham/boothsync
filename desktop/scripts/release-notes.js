// node scripts/release-notes.js <git folder> <from sha or ""> <to sha> <version> <out.json>
// One release's notes, the same everywhere they show: the releases repo, the main repo's release and the
// app's What's New (src/whatsnew.json). The items are the titles of the pull requests merged into main
// between the last release (`from`) and this one (`to`), newest first; with none, the latest commit's subject.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAX_ITEMS = 12;

/** The pull request titles in `log` output: each merge's body starts with its PR's title. */
function titlesFrom(merges) {
  return merges.map((body) => body.split("\n").map((l) => l.trim()).find(Boolean)).filter(Boolean);
}

function main() {
  const [dir, from, to, version, out] = process.argv.slice(2);
  if (!dir || !to || !version || !out) throw new Error("usage: release-notes.js <dir> <from|''> <to> <version> <out.json>");
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  let range = to;
  if (from) {
    try {
      git("cat-file", "-e", from);
      range = `${from}..${to}`;
    } catch {
      range = `${to}~1..${to}`; // the last release isn't in this clone's history: this release's own merge
    }
  } else {
    range = `${to}~1..${to}`;
  }
  const raw = git("log", "--merges", "--first-parent", "--format=%b%x00", range);
  let items = titlesFrom(raw.split("\0").filter((b) => b.trim()));
  if (!items.length) items = [git("log", "-1", "--format=%s", to).trim()];
  const notes = { version, date: new Date().toISOString().slice(0, 10), items: items.slice(0, MAX_ITEMS) };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(notes, null, 2) + "\n");
  console.log(`${out}: ${notes.items.length} item(s)`);
}

if (require.main === module) main();
module.exports = { titlesFrom };

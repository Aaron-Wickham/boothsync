// node scripts/release-notes.js <git folder> <from sha or ""> <to sha> <version> <out.json>
// One release's notes, the same everywhere they show: the releases repo, the main repo's release and the
// app's What's New (src/whatsnew.json). One item per pull request merged into main between the last
// release (`from`) and this one (`to`): the PR's "Release note:" lines when its description has any
// (written for the people using MultiCut), else its title. A PR whose release note is "none" (a docs or
// tooling change nobody using the app would notice) adds nothing. With nothing left, one line says so.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAX_ITEMS = 12;

/** The PR's "Release note:" lines; [] when it has none; null when it says "none". */
function releaseNotesIn(body) {
  const lines = [...String(body || "").matchAll(/^\s*release note:\s*(.+?)\s*$/gim)].map((m) => m[1]);
  if (lines.some((l) => /^none\.?$/i.test(l))) return null;
  return lines;
}

/** Each merge's items: its PR's release notes, else its title (the first line of the merge's body). */
function itemsFrom(merges, prBody) {
  const out = [];
  for (const { subject, body } of merges) {
    const title = body.split("\n").map((l) => l.trim()).find(Boolean);
    const pr = /^Merge pull request #(\d+)/.exec(subject);
    const notes = pr ? releaseNotesIn(prBody(Number(pr[1]))) : [];
    if (notes === null) continue;
    if (notes.length) out.push(...notes);
    else if (title) out.push(title);
  }
  return out;
}

/** Back-compat for tests: the titles alone. */
function titlesFrom(bodies) {
  return itemsFrom(bodies.map((body) => ({ subject: "", body })), () => "");
}

function main() {
  const [dir, from, to, version, out] = process.argv.slice(2);
  if (!dir || !to || !version || !out) throw new Error("usage: release-notes.js <dir> <from|''> <to> <version> <out.json>");
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  let range = `${to}~1..${to}`;
  if (from) {
    try {
      git("cat-file", "-e", from);
      range = `${from}..${to}`;
    } catch {
      // the last release isn't in this clone's history: this release's own merge
    }
  }
  const raw = git("log", "--merges", "--first-parent", "--format=%s%x1f%b%x00", range);
  const merges = raw.split("\0").filter((x) => x.trim()).map((x) => {
    const [subject, body = ""] = x.replace(/^\n+/, "").split("\x1f");
    return { subject, body };
  });
  const prBody = (n) => {
    try {
      return execFileSync("gh", ["pr", "view", String(n), "--json", "body", "-q", ".body"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return ""; // offline or no gh: the title stands in
    }
  };
  let items = itemsFrom(merges, prBody);
  if (!items.length) items = ["Small fixes and improvements behind the scenes."];
  const notes = { version, date: new Date().toISOString().slice(0, 10), items: items.slice(0, MAX_ITEMS) };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(notes, null, 2) + "\n");
  console.log(`${out}: ${notes.items.length} item(s)`);
}

if (require.main === module) main();
module.exports = { titlesFrom, itemsFrom, releaseNotesIn };

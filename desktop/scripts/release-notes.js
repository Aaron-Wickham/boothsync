// node scripts/release-notes.js <git folder> <from sha or ""> <to sha> <version> <out.json>
// One release's notes, the same everywhere they show: the releases repo, the main repo's release and the
// app's What's New (src/whatsnew.json). A version with its own section in CHANGELOG.md uses that, as written.
// Else one item per change that reached main between the last release
// (`from`) and this one (`to`), however it got there:
//   - a merged pull request ("Merge pull request #12 …") or a squashed one ("Title (#12)"): the
//     "Release note:" lines of its description (written for the people using BoothSync), else its title;
//   - a commit pushed straight to main: the "Release note:" lines of its message, else its first line.
// "Release note: none" (a docs or tooling change nobody using the app would notice) adds nothing. Beside other notes it
// doesn't hide them. Dependabot's own pull requests ("chore(deps): …", .github/dependabot.yml) count as "none".
// `**Release note:** …`, `- Release note: …` and `Release notes: …` read the same as the plain form.
// When GitHub can't be asked for a pull request's description (offline, gh signed out), its title is NOT
// used: it may be a "none" change. Its commit message's own "Release note:" lines still count.
// With nothing left, one line says so. No item is ever dropped: what shows them shortens them, and says so.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const DEPENDABOT = /^chore\(deps(-dev)?\): /;
const NOTE = /^[ \t]*(?:[-*+>][ \t]+)?[*_]{0,2}release notes?[*_]{0,2}[ \t]*:[*_]{0,2}[ \t]*(.+?)[ \t]*$/gim;

/** The "Release note:" lines of a description or commit message; [] when it has none; null when all they say is "none". */
function releaseNotesIn(body) {
  const lines = [...String(body || "").matchAll(NOTE)]
    .map((m) => m[1].replace(/[*_]{2}$/, "").trim())
    .filter(Boolean);
  const notes = lines.filter((l) => !/^none\.?$/i.test(l));
  return lines.length && !notes.length ? null : notes;
}

/** What a commit on main is: { pr, title } (pr: its pull request's number, or null). */
function describe({ subject = "", body = "" }) {
  const merge = /^Merge pull request #(\d+)/.exec(subject);
  // GitHub's merge commit: the pull request's title is the first line of the body
  if (merge) return { pr: Number(merge[1]), title: body.split("\n").map((l) => l.trim()).find(Boolean) || "" };
  const squash = /^(.*\S)\s*\(#(\d+)\)$/.exec(subject.trim());
  if (squash) return { pr: Number(squash[2]), title: squash[1] };
  // another merge (a branch merged by hand): its subject isn't written for anyone using the app
  if (/^Merge (branch|remote-tracking branch|tag|commit) /.test(subject)) return { pr: null, title: "" };
  return { pr: null, title: subject.trim() };
}

/**
 * Each commit's items. `prBody(n)`: the pull request's description; "" when it has none or `n` isn't a
 * pull request; null when it couldn't be read (then the title is never used: see the top of this file).
 * Returns { items, unknown }: `unknown` lists the pull requests left out because they couldn't be read.
 */
function notesFrom(commits, prBody) {
  const items = [];
  const unknown = [];
  const add = (lines) => {
    for (const l of lines) if (l && !items.includes(l)) items.push(l);
  };
  for (const commit of commits) {
    const { pr, title } = describe(commit);
    const own = releaseNotesIn(`${commit.subject || ""}\n${commit.body || ""}`);
    if (own === null) continue; // the commit itself says "none"
    if (DEPENDABOT.test(title) && !own.length) continue;
    if (pr === null) {
      add(own.length ? own : [title]);
      continue;
    }
    const described = prBody(pr);
    if (described === null || described === undefined) {
      if (own.length) add(own);
      else unknown.push(pr);
      continue;
    }
    const notes = releaseNotesIn(described);
    if (notes === null) continue;
    add(notes.length ? notes : own.length ? own : [title]);
  }
  return { items, unknown };
}

/** The items alone (see notesFrom). */
function itemsFrom(commits, prBody) {
  return notesFrom(commits, prBody).items;
}

/** The items of `version`'s own section of the changelog ("## 1.0.9 (date)"), each as one line; [] without one. */
function changelogItems(text, version) {
  const section = String(text || "").split(/^## /m).find((x) => x.split(/\s/, 1)[0] === version);
  if (!section) return [];
  const items = [];
  let open = false;
  for (const line of section.split("\n").slice(1)) {
    if (line.startsWith("- ")) items.push(line.slice(2).trim());
    else if (open && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    open = line.startsWith("- ") || (open && /^\s+\S/.test(line));
  }
  return items;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Ask gh for a pull request's description: a string, "" when gh says there is no such pull request, null
 * when it couldn't be asked (tried `waits.length + 1` times, a pause between).
 */
function readPrBody(n, run, waits = [2000, 6000]) {
  for (let attempt = 0; ; attempt++) {
    try {
      return String(run(n));
    } catch (e) {
      const said = String((e && e.stderr) || "");
      if (/could not resolve to a pullrequest|no pull requests? found|not found/i.test(said)) return "";
      if (attempt >= waits.length) return null;
      sleep(waits[attempt]);
    }
  }
}

/** The update prompt's short summary (latest.json's `notes`): whole items only, as many as fit in
 * `max` characters, then how many more there are. Never cut inside a sentence. */
function summaryOf(items, max = 300) {
  const list = (items || []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
  if (!list.length) return "";
  const more = (n) => (n > 0 ? ` And ${n} more.` : "");
  const kept = [];
  for (const item of list) {
    const next = [...kept, item];
    if (kept.length && next.join(" ").length + more(list.length - next.length).length > max) break;
    kept.push(item);
  }
  if (kept.length === 1 && kept[0].length + more(list.length - 1).length > max) {
    // one very long item: its first sentence, else cut at a word
    const first = kept[0].match(/^.*?[.!?](?=\s|$)/);
    const room = max - more(list.length - 1).length;
    kept[0] = first && first[0].length <= room ? first[0] : kept[0].slice(0, room - 1).replace(/\s+\S*$/, "") + "…";
  }
  return kept.join(" ") + more(list.length - kept.length);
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
      // the last release isn't in this clone's history: this release's own commit
    }
  }
  let written = [];
  try {
    written = changelogItems(execFileSync("git", ["-C", dir, "show", `${to}:CHANGELOG.md`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), version);
  } catch {
    // no changelog in this commit
  }
  const raw = git("log", "--first-parent", "--format=%s%x1f%b%x00", range);
  const commits = raw.split("\0").filter((x) => x.trim()).map((x) => {
    const [subject, body = ""] = x.replace(/^\n+/, "").split("\x1f");
    return { subject, body };
  });
  const gh = (n) => execFileSync("gh", ["pr", "view", String(n), "--json", "body", "-q", ".body"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const seen = new Map();
  const prBody = (n) => {
    if (!seen.has(n)) seen.set(n, readPrBody(n, gh));
    return seen.get(n);
  };
  const { items: found, unknown } = written.length ? { items: written, unknown: [] } : notesFrom(commits, prBody);
  if (unknown.length) console.error(`release notes: couldn't read pull request(s) ${unknown.map((n) => "#" + n).join(", ")}; left out (their titles may not be for users)`);
  const items = found.length ? found : ["Small fixes and improvements behind the scenes."];
  const notes = { version, date: new Date().toISOString().slice(0, 10), items };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(notes, null, 2) + "\n");
  console.log(`${out}: ${notes.items.length} item(s)`);
}

if (require.main === module) main();
module.exports = { changelogItems, describe, itemsFrom, notesFrom, readPrBody, releaseNotesIn, summaryOf };

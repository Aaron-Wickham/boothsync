// node --test test/  (npm test): the release notes shown in both repos and the app's What's New
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { changelogItems, describe, itemsFrom, notesFrom, readPrBody, releaseNotesIn, summaryOf } = require("../scripts/release-notes.js");

test("a PR's Release note: lines win over its title; \"none\" leaves it out", () => {
  const merges = [
    { subject: "Merge pull request #57 from a/b", body: "Release sync: tech title" },
    { subject: "Merge pull request #56 from a/c", body: "Docs: README" },
    { subject: "Merge pull request #52 from a/d", body: "\n  Never black: hand over  \n\nlonger text" },
  ];
  const bodies = {
    57: "## What\nRelease note: What's New shows what changed in each version.\nrelease note:   Faster updates. ",
    56: "Release note: none",
    52: "No note here",
  };
  assert.deepEqual(itemsFrom(merges, (n) => bodies[n]), [
    "What's New shows what changed in each version.",
    "Faster updates.",
    "Never black: hand over",
  ]);
  assert.equal(releaseNotesIn("Release note: None."), null);
  assert.deepEqual(releaseNotesIn(""), []);
});

test("bold, bulleted and plural forms read the same as the plain one", () => {
  assert.deepEqual(releaseNotesIn("**Release note:** Clips export faster."), ["Clips export faster."]);
  assert.deepEqual(releaseNotesIn("**Release note**: Clips export faster."), ["Clips export faster."]);
  assert.deepEqual(releaseNotesIn("- Release note: One.\n* **Release note:** Two.\n  + release notes: Three."), ["One.", "Two.", "Three."]);
  assert.deepEqual(releaseNotesIn("__Release note:__ Four.\n**Release note: Five.**"), ["Four.", "Five."]);
  assert.equal(releaseNotesIn("- **Release note:** none"), null);
  assert.equal(releaseNotesIn("**Release note:** None."), null);
  // prose that mentions the words, a comment in a template and an empty line add nothing
  assert.deepEqual(releaseNotesIn("See the release note: it is long.\n<!-- Release note: what changed -->\nRelease note:"), []);
});

test("squash merges: the number at the end of the subject is the pull request", () => {
  assert.deepEqual(describe({ subject: "Timeline: new handles (#63)", body: "* wip\n* more" }), { pr: 63, title: "Timeline: new handles" });
  assert.deepEqual(describe({ subject: "Merge pull request #61 from a/b", body: "\nSite video\n" }), { pr: 61, title: "Site video" });
  const commits = [
    { subject: "Timeline: new handles (#63)", body: "" },
    { subject: "Tooling (#64)", body: "" },
    { subject: "Faster sync (#65)", body: "Release note: Sync is twice as fast." },
  ];
  const bodies = { 63: "Release note: Handles are easier to grab.", 64: "**Release note:** none", 65: "" };
  assert.deepEqual(itemsFrom(commits, (n) => bodies[n]), ["Handles are easier to grab.", "Sync is twice as fast."]);
});

test("commits pushed straight to main: their own Release note lines, else their first line", () => {
  const commits = [
    { subject: "Fix the export crash on long sets", body: "" },
    { subject: "bump deps", body: "Release note: none" },
    { subject: "Rework cache", body: "Details.\n\n- Release note: Projects open faster." },
    { subject: "Merge branch 'main' of github.com:a/b", body: "" },
    { subject: "Fix the export crash on long sets", body: "" },
  ];
  assert.deepEqual(itemsFrom(commits, () => assert.fail("no pull request to ask about")), [
    "Fix the export crash on long sets",
    "Projects open faster.",
  ]);
});

test("when GitHub can't be asked, a pull request's title is never published", () => {
  const commits = [
    { subject: "Merge pull request #70 from a/b", body: "Internal: rename the build folder" },
    { subject: "CI tweaks (#71)", body: "" },
    { subject: "Louder crowd (#72)", body: "**Release note:** The crowd mix can go louder." },
    { subject: "Quiet (#73)", body: "Release note: none" },
  ];
  assert.deepEqual(notesFrom(commits, () => null), { items: ["The crowd mix can go louder."], unknown: [70, 71] });
});

test("asking gh: tried again after a failure, \"no such pull request\" is not a failure", () => {
  let calls = 0;
  const flaky = () => {
    if (++calls < 3) throw Object.assign(new Error("x"), { stderr: "error connecting to api.github.com" });
    return "Release note: Yes.\n";
  };
  assert.equal(readPrBody(1, flaky, [0, 0]), "Release note: Yes.\n");
  assert.equal(calls, 3);
  calls = 0;
  const down = () => {
    calls++;
    throw Object.assign(new Error("x"), { stderr: "error connecting to api.github.com" });
  };
  assert.equal(readPrBody(1, down, [0, 0]), null);
  assert.equal(calls, 3);
  const issue = () => {
    throw Object.assign(new Error("x"), { stderr: "GraphQL: Could not resolve to a PullRequest with the number of 12." });
  };
  assert.equal(readPrBody(12, issue, [0, 0]), "");
});

test("the update prompt's summary keeps whole items and says how many more there are", () => {
  const items = Array.from({ length: 12 }, (_, i) => `Change number ${i + 1} is described in a full sentence of ordinary length.`);
  const s = summaryOf(items, 300);
  assert.ok(s.length <= 300, s);
  assert.match(s, / And \d+ more\.$/);
  const kept = s.replace(/ And \d+ more\.$/, "");
  assert.ok(items.join(" ").startsWith(kept) && kept.endsWith("."), "no item is cut");
  assert.equal(Number(s.match(/And (\d+) more/)[1]) + kept.split(". ").length, 12);
  assert.equal(summaryOf(["One.", "Two."], 300), "One. Two.");
  assert.equal(summaryOf([], 300), "");
  const long = summaryOf(["First sentence here. " + "word ".repeat(100), "Other."], 120);
  assert.equal(long, "First sentence here. And 1 more.");
  assert.ok(summaryOf(["word ".repeat(100)], 80).length <= 80);
});

test("a version's section of the changelog is its notes, whole, and no other version's", () => {
  const text = "# Changelog\n\n## 1.0.30 (2027-01-02)\n\n**New**\n\n- One thing.\n- Another, in\n  two lines.\n\n**Fixed**\n\n- A third.\n\n## 1.0.3 (2026-12-20)\n\n- Old.\n";
  assert.deepEqual(changelogItems(text, "1.0.30"), ["One thing.", "Another, in two lines.", "A third."]);
  assert.deepEqual(changelogItems(text, "1.0.3"), ["Old."]);
  assert.deepEqual(changelogItems(text, "1.0.31"), []);
  assert.deepEqual(changelogItems("", "1.0.3"), []);
});

/** release-notes.js run on a small repo: the items it wrote. */
function run(changelog, note, version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
    git("init", "-q");
    if (changelog) fs.writeFileSync(path.join(dir, "CHANGELOG.md"), changelog);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", note);
    git("commit", "-q", "--allow-empty", "-m", note);
    const out = path.join(dir, "out.json");
    execFileSync("node", [path.join(__dirname, "..", "scripts", "release-notes.js"), dir, "", git("rev-parse", "HEAD"), version, out]);
    return JSON.parse(fs.readFileSync(out, "utf8")).items;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("no note is ever dropped: 18 in one release are 18 in its notes", () => {
  const all = Array.from({ length: 18 }, (_, i) => `Change ${i + 1}.`);
  assert.deepEqual(run("", ["Title", "", ...all.map((x) => `Release note: ${x}`)].join("\n"), "1.0.9"), all);
});

test("the changelog's section wins over the pull requests' lines; another version's doesn't", () => {
  const log = "# Changelog\n\n## 1.0.9 (2027-01-02)\n\n- As written.\n";
  assert.deepEqual(run(log, "Title\n\nRelease note: As merged.", "1.0.9"), ["As written."]);
  assert.deepEqual(run(log, "Title\n\nRelease note: As merged.", "1.0.10"), ["As merged."]);
});

test("a \"none\" line beside real notes doesn't hide them", () => {
  assert.deepEqual(releaseNotesIn("Release note: Clips export faster.\nRelease note: none"), ["Clips export faster."]);
  assert.equal(releaseNotesIn("Release note: none\nRelease note: None."), null);
});

test("Dependabot's pull requests add nothing", () => {
  const commits = [{ subject: "Merge pull request #90 from a/dependabot/npm", body: "chore(deps-dev): bump electron from 1 to 2" }, { subject: "chore(deps): bump vite (#91)", body: "" }];
  assert.deepEqual(itemsFrom(commits, () => "Bumps electron."), []);
});

test("the check on a pull request: a note or \"none\" passes, neither is refused", () => {
  const check = (body) => spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "check-release-note.js")], { encoding: "utf8", env: { ...process.env, PR_BODY: body } });
  assert.equal(check("Release note: Clips export faster.\n\nMore").status, 0);
  assert.equal(check("Release note: none").status, 0);
  const none = check("Fixes things. $(touch x) `x`");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /Release note:/);
  assert.equal(check("").status, 1);
});

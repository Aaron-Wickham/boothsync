#!/usr/bin/env node
// How many times each release's installer was downloaded, as GitHub counts it: `npm run downloads`.
// Reads the public releases of the releases repo with the gh CLI (no tracking on the website).
// A download is any fetch of the .dmg: a new user from the website, and an existing copy updating itself.
const { execFileSync } = require("node:child_process");

const REPO = "Aaron-Wickham/boothsync-releases";

/** One row per release, newest first: { version, date, downloads }, from GitHub's releases list. */
function tally(releases) {
  return (Array.isArray(releases) ? releases : [])
    .filter((r) => r && !r.draft)
    .map((r) => ({
      version: String(r.tag_name || "").replace(/^v/, ""),
      date: String(r.published_at || "").slice(0, 10),
      downloads: (r.assets || []).filter((a) => /\.dmg$/i.test(a.name || "")).reduce((n, a) => n + (a.download_count || 0), 0),
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** The table as text: each release, then the total and the last 30 days of releases. */
function report(rows, today = new Date().toISOString().slice(0, 10)) {
  const total = rows.reduce((n, r) => n + r.downloads, 0);
  const since = new Date(Date.parse(today) - 30 * 86_400_000).toISOString().slice(0, 10);
  const recent = rows.filter((r) => r.date >= since).reduce((n, r) => n + r.downloads, 0);
  const lines = rows.map((r) => `${r.version.padEnd(10)} ${r.date}  ${String(r.downloads).padStart(6)}`);
  return [
    "version    released    downloads",
    ...lines,
    "",
    `All releases: ${total}`,
    `Releases of the last 30 days: ${recent}`,
    "Counts every fetch of the installer: new users and copies updating themselves.",
  ].join("\n");
}

if (require.main === module) {
  let out;
  try {
    out = execFileSync("gh", ["api", `repos/${REPO}/releases`, "--paginate", "--slurp"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    console.error(`couldn't read the releases with gh: ${String(e.message).split("\n")[0]}`);
    process.exit(1);
  }
  console.log(report(tally(JSON.parse(out).flat())));
}

module.exports = { tally, report };

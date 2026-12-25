const test = require("node:test");
const assert = require("node:assert/strict");
const { tally, report } = require("../scripts/downloads.js");

const releases = [
  { tag_name: "v0.1.506", published_at: "2026-11-29T10:00:00Z", assets: [{ name: "BoothSync-0.1.506-arm64.dmg", download_count: 9 }, { name: "latest.json", download_count: 40 }] },
  { tag_name: "v1.0.0", published_at: "2026-12-25T09:58:00Z", assets: [{ name: "BoothSync-1.0.0-arm64.dmg", download_count: 2 }, { name: "BoothSync-1.0.0-arm64.dmg.blockmap", download_count: 7 }] },
  { tag_name: "v1.0.1", published_at: null, draft: true, assets: [{ name: "x.dmg", download_count: 5 }] },
];

test("download counts: the installer only, newest release first, drafts left out", () => {
  assert.deepEqual(tally(releases), [
    { version: "1.0.0", date: "2026-12-25", downloads: 2 },
    { version: "0.1.506", date: "2026-11-29", downloads: 9 },
  ]);
  assert.deepEqual(tally(null), []);
});

test("the report totals every release and the last 30 days of them", () => {
  const text = report(tally(releases), "2026-12-26");
  assert.match(text, /All releases: 11/);
  assert.match(text, /Releases of the last 30 days: 11/);
  assert.match(report(tally(releases), "2027-01-10"), /Releases of the last 30 days: 2/);
});

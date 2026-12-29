// CI's check on a pull request (.github/workflows/release-note.yml): its description, in PR_BODY, has a "Release note:"
// line, read by the release's own parser. "Release note: none" counts.
"use strict";
const { releaseNotesIn } = require("./release-notes.js");

const notes = releaseNotesIn(process.env.PR_BODY);
if (notes !== null && !notes.length) {
  console.error('This pull request\'s description has no "Release note:" line. Add one or more, in plain words for the people using BoothSync, or "Release note: none" if nobody using the app would notice the change.');
  process.exit(1);
}
console.log(notes === null ? "Nothing for the release notes." : notes.map((n) => `- ${n}`).join("\n"));

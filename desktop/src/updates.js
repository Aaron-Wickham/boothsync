// Is there a newer BoothSync? On launch and every few hours after (quietly), and from Help › Check for Updates… the app reads a small
// release feed and, when a newer version is out, offers to open its download page. It never downloads or
// installs anything itself: replacing the app is the user's (drag the new one to Applications).
//
// The feed is a public JSON file: {"version": "0.2.0", "url": "https://…/BoothSync-0.2.0-arm64.dmg", "notes": "…"}.
// Its address is package.json "updateFeed" (or BOOTHSYNC_UPDATE_FEED); empty: no checking at all. Both the
// feed and the download it names must be https addresses in BoothSync's releases repo on GitHub.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app, dialog, net, shell } = require("electron");
const { releasesUrl, scratchRun } = require("./rules");

const FEED = process.env.BOOTHSYNC_UPDATE_FEED || process.env.MULTICUT_UPDATE_FEED || require("../package.json").updateFeed || "";
const TIMEOUT_MS = 8000;

/** This Mac's own copy, run from the source folder: it never needs the download prompt. */
function selfUpdating() {
  try {
    return require("./config").engineConfig().mode === "repo";
  } catch {
    return false;
  }
}

/** -1, 0, 1: a against b, as dotted numbers ("0.10.0" > "0.9.3"); anything after "-" is ignored. */
function compareVersions(a, b) {
  const parts = (v) => String(v).split("-")[0].split(".").map((x) => parseInt(x, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * The feed's answer, when it names a newer version whose download is in BoothSync's releases on GitHub
 * (https, that host, that repo: a feed can't send anyone anywhere else); else null.
 */
function newer(feed, current) {
  if (!feed || typeof feed.version !== "string" || typeof feed.url !== "string") return null;
  if (!releasesUrl(feed.url)) return null;
  return compareVersions(feed.version, current) > 0 ? feed : null;
}

const skippedFile = () => path.join(app.getPath("userData"), "update-skipped.json");
function skipped() {
  try {
    return JSON.parse(fs.readFileSync(skippedFile(), "utf8")).version || null;
  } catch {
    return null;
  }
}
function skip(version) {
  try {
    fs.writeFileSync(skippedFile(), JSON.stringify({ version }));
  } catch {
    /* only a convenience: it asks again next launch */
  }
}

let askedAbout = null; // the version already offered this launch: the checks after it don't ask again

async function readFeed() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    if (!releasesUrl(FEED)) return null; // only ever BoothSync's releases
    const res = await net.fetch(FEED, { signal: ctl.signal, cache: "no-cache" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The app's name now, from the feed: "BoothSync" once BoothSync is renamed (the feed's "product"), else null.
 * Only a plain name of letters, digits and spaces is shown.
 */
function renamedTo(feed, current) {
  const p = feed && typeof feed.product === "string" ? feed.product.trim() : "";
  return /^[A-Za-z][A-Za-z0-9 ]{0,29}$/.test(p) && p !== current ? p : null;
}

/**
 * Check the feed. `quiet` (on launch, and every few hours after): say something only when a newer version is out that the user hasn't
 * chosen to skip, once a launch. Otherwise (the menu item) always answer, up to date or not.
 */
async function checkForUpdates(win, { quiet }) {
  if (scratchRun(app.isPackaged, process.env)) {
    if (!quiet) await dialog.showMessageBox(win, { type: "info", message: "This is a scratch copy of BoothSync. It doesn't check for updates.", buttons: ["OK"] });
    return;
  }
  if (selfUpdating()) {
    // this Mac's own copy runs from a copy of main the auto-release keeps current (scripts/auto-release.sh)
    if (!quiet) await dialog.showMessageBox(win, { type: "info", message: `BoothSync ${app.getVersion()} updates itself from main.`, detail: "New versions arrive within 15 minutes of being merged, once BoothSync is closed.", buttons: ["OK"] });
    return;
  }
  if (!FEED) {
    if (!quiet) await dialog.showMessageBox(win, { type: "info", message: "Update checks aren't set up for this copy of BoothSync.", buttons: ["OK"] });
    return;
  }
  const feed = await readFeed();
  const update = newer(feed, app.getVersion());
  if (!update) {
    if (!quiet) {
      await dialog.showMessageBox(win, {
        type: "info",
        message: feed ? `BoothSync ${app.getVersion()} is the latest version.` : "Couldn't check for updates. Try again later.",
        buttons: ["OK"],
      });
    }
    return;
  }
  if (quiet && (skipped() === update.version || askedAbout === update.version)) return;
  askedAbout = update.version;
  const product = renamedTo(update, app.getName());
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: product ? `${app.getName()} is now ${product}` : `BoothSync ${update.version} is out`,
    detail: (product
      ? [update.notes, `${product} ${update.version} is the next version of ${app.getName()}. Download it and drag it to Applications. Your projects come with it. Once it opens them, you can delete ${app.getName()}.`]
      : [update.notes, `You have ${app.getVersion()}. Download it, then drag it to Applications to replace this one. Your projects stay as they are.`])
      .filter(Boolean)
      .join("\n\n"),
    buttons: ["Download", "Later", "Skip This Version"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) shell.openExternal(update.url);
  else if (response === 2) skip(update.version);
}

module.exports = { checkForUpdates, compareVersions, newer, renamedTo };

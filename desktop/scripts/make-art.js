// Renders the app's art with Electron's own Chromium (so it matches the brand files exactly):
//   build/icon.icns, build/icon.png   from docs/brand/app-icon.svg (and app-icon-small.svg at 16 and 32 px)
//   build/background.tiff             the installer window, from build/dmg-background.html at 1x and 2x
//   docs/brand/social-preview.png     the GitHub link preview (1280×640), from docs/brand/social-preview.html
// Run: npm run art   (Electron runs this file; macOS's iconutil and tiffutil assemble the results)
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow } = require("electron");

const DESKTOP = path.join(__dirname, "..");
const BRAND = path.join(DESKTOP, "..", "docs", "brand");
const BUILD = path.join(DESKTOP, "build");
const WORK = path.join(BUILD, ".art"); // scratch pages and frames (removed when done)

/** One hidden window for every shot: a fresh window right after one is closed fails to load. */
let win = null;

/** A PNG of the page at `file` laid out `w`×`h` CSS px and drawn at `scale` device pixels per px (sharp, not stretched). */
async function shot(file, w, h, scale) {
  if (!win) {
    win = new BrowserWindow({ show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  }
  const pw = Math.round(w * scale);
  const ph = Math.round(h * scale);
  win.setContentSize(pw, ph);
  await win.loadFile(file);
  win.webContents.setZoomFactor(scale);
  await win.webContents.executeJavaScript("document.fonts ? document.fonts.ready.then(() => true) : true");
  await new Promise((r) => setTimeout(r, 250));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: pw, height: ph });
  const size = img.getSize();
  return (size.width === pw ? img : img.resize({ width: pw, height: ph, quality: "best" })).toPNG();
}

/** An SVG drawn at `px` × `px` on a transparent page. */
function svgPage(file) {
  const svg = fs.readFileSync(file, "utf8");
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:transparent">${svg.replace("<svg ", '<svg style="display:block;width:100vw;height:100vh" ')}</body></html>`;
  const tmp = path.join(WORK, `${path.basename(file)}.html`);
  fs.writeFileSync(tmp, html);
  return tmp;
}

async function icons() {
  const big = svgPage(path.join(BRAND, "app-icon.svg"));
  const small = svgPage(path.join(BRAND, "app-icon-small.svg"));
  const set = path.join(WORK, "BoothSync.iconset");
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  // [file name, pixels]: 32 px and under use the brand's small cut, which survives at that size
  const sizes = [["icon_16x16", 16], ["icon_16x16@2x", 32], ["icon_32x32", 32], ["icon_32x32@2x", 64], ["icon_128x128", 128],
    ["icon_128x128@2x", 256], ["icon_256x256", 256], ["icon_256x256@2x", 512], ["icon_512x512", 512], ["icon_512x512@2x", 1024]];
  for (const [name, px] of sizes) {
    const draw = px <= 32 ? small : big;
    fs.writeFileSync(path.join(set, `${name}.png`), await shot(draw, px, px, 1));
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", path.join(BUILD, "icon.icns")]);
  fs.copyFileSync(path.join(set, "icon_512x512@2x.png"), path.join(BUILD, "icon.png"));
  console.log("build/icon.icns, build/icon.png");
}

async function background() {
  const page = path.join(BUILD, "dmg-background.html");
  const one = path.join(WORK, "bg.png");
  const two = path.join(WORK, "bg@2x.png");
  fs.writeFileSync(one, await shot(page, 540, 380, 1));
  fs.writeFileSync(two, await shot(page, 540, 380, 2));
  execFileSync("tiffutil", ["-cathidpicheck", one, two, "-out", path.join(BUILD, "background.tiff")]);
  console.log("build/background.tiff");
}

async function social() {
  fs.writeFileSync(path.join(BRAND, "social-preview.png"), await shot(path.join(BRAND, "social-preview.html"), 1280, 640, 1));
  console.log("docs/brand/social-preview.png");
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  try {
    await icons();
    await background();
    await social();
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  app.quit();
});

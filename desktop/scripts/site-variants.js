// The website's images in the sizes and formats the page asks for (site/index.html, srcset): for each
// <name>.jpg at full size (2880 wide, sharp on a Retina screen)
//   <name>.webp        the same size, WebP (about half the bytes)
//   <name>-1440.jpg    half the size, for ordinary screens and phones
//   <name>-1440.webp   the same, WebP
// Made by Chromium itself (a canvas in a blank page), so no image tool has to be installed.
// scripts/capture-site.js calls variantsOf() for every image it takes. To make them again for images
// already on disk, without retaking them:
//   npx electron scripts/site-variants.js ../site/shots
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const SMALL = 1440;
const QUALITY = { jpeg: 0.82, webp: 0.8 };

/** The files made for an image `name` that is `width` wide: [{ file, width, type }]. */
function variantNames(name, width) {
  const out = [{ file: `${name}.webp`, width, type: "webp" }];
  if (width > SMALL) out.push({ file: `${name}-${SMALL}.jpg`, width: SMALL, type: "jpeg" }, { file: `${name}-${SMALL}.webp`, width: SMALL, type: "webp" });
  return out;
}

/** The full-size images among `files`: not their smaller copies, and not the videos' posters (a poster can't offer sizes or formats). */
const fullSize = (files) => files.filter((f) => f.endsWith(".jpg") && !f.endsWith(`-${SMALL}.jpg`) && f !== "drop.jpg" && f !== "result.jpg");

/** In the blank page: draw the image at `width` and hand back its bytes as base64. */
const ENCODE = (dataUrl, width, type, quality) => `(async () => {
  const img = new Image();
  img.src = ${JSON.stringify(dataUrl)};
  await img.decode();
  const w = Math.min(${width}, img.naturalWidth);
  const h = Math.round(img.naturalHeight * w / img.naturalWidth);
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const url = canvas.toDataURL("image/${type}", ${quality});
  if (!url.startsWith("data:image/${type}")) throw new Error("this Chromium can't write ${type}");
  return url.slice(url.indexOf(",") + 1);
})()`;

/** A hidden blank page to encode in. Close it with win.destroy(). */
async function variantWindow(BrowserWindow) {
  const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { offscreen: true, backgroundThrottling: false } });
  await win.loadURL("about:blank");
  return win;
}

/**
 * Write `name`'s variants into `out` from `source` (the image's bytes: the PNG it was captured as, or its
 * JPEG) and return what was written: [{ file, width, type, bytes }]. Throws when one can't be made, so a
 * capture never publishes a page whose images are half there.
 */
async function variantsOf(win, name, source, mime, width, out) {
  const dataUrl = `data:${mime};base64,${source.toString("base64")}`;
  const made = [];
  for (const v of variantNames(name, width)) {
    const b64 = await win.webContents.executeJavaScript(ENCODE(dataUrl, v.width, v.type, QUALITY[v.type]));
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length < 1000) throw new Error(`${v.file}: nothing was encoded`);
    fs.writeFileSync(path.join(out, v.file), bytes);
    made.push({ ...v, bytes: bytes.length });
  }
  return made;
}

module.exports = { SMALL, variantNames, fullSize, variantWindow, variantsOf };

// run by itself (`electron scripts/site-variants.js <folder>`; under Electron require.main isn't this
// module): the variants of every full-size image already in the folder
if (process.versions.electron && process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const { app, BrowserWindow, nativeImage } = require("electron");
  const dir = path.resolve(process.argv[process.argv.length - 1]);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    try {
      const win = await variantWindow(BrowserWindow);
      const shots = fullSize(fs.readdirSync(dir));
      for (const f of shots) {
        const bytes = fs.readFileSync(path.join(dir, f));
        const { width } = nativeImage.createFromBuffer(bytes).getSize();
        const made = await variantsOf(win, f.slice(0, -4), bytes, "image/jpeg", width, dir);
        console.log(`${f} (${Math.round(bytes.length / 1000)} kB): ${made.map((m) => `${m.file} ${Math.round(m.bytes / 1000)} kB`).join(", ")}`);
      }
      win.destroy();
    } catch (e) {
      console.error(e);
      process.exitCode = 1;
    }
    app.quit();
  });
}

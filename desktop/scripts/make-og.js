// Renders scripts/og-card.html to site/og.jpg (1200x630), the picture a shared link shows: `npm run og`.
// Run it again when the headline or the brand marks change; the file is committed, not made at release.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 630, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadFile(path.join(__dirname, "og-card.html"));
  await win.webContents.executeJavaScript("document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 300)))");
  const image = (await win.webContents.capturePage()).resize({ width: 1200, height: 630, quality: "best" });
  const out = path.join(__dirname, "..", "..", "site", "og.jpg");
  fs.writeFileSync(out, image.toJPEG(92));
  console.log(`og.jpg ${image.getSize().width}×${image.getSize().height}, ${Math.round(fs.statSync(out).size / 1024)} KB`);
  app.quit();
});

// About BoothSync's page: fills in the version and the engine's rows, and hands the buttons to the app
// (window.about, from preload.js).
"use strict";
(() => {
  const app = window.about;
  const set = (id, text) => {
    document.getElementById(id).textContent = text || " ";
  };

  async function fill() {
    const info = await app.info();
    if (!info) return;
    set("version", `Version ${info.version}`);
    set("engine", info.engine);
    set("folder", info.folder);
  }

  document.getElementById("updates").addEventListener("click", () => app.checkForUpdates());
  document.getElementById("whatsnew").addEventListener("click", () => app.whatsNew());
  document.getElementById("licences").addEventListener("click", () => app.licences());
  document.getElementById("logs").addEventListener("click", () => app.showLogs());
  // back in front (the engine may have started or stopped meanwhile): the rows again
  window.addEventListener("focus", fill);
  fill();
})();

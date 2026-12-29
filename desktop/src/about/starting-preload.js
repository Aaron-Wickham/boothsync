// The starting window's one way in: main.js says what is happening ("Downloading BoothSync's engine: 120 of
// 640 MB"), how far along (a fraction, or null for the moving bar) and whether there is a download to cancel. Only
// that Cancel goes back.
"use strict";
const { ipcRenderer } = require("electron");

ipcRenderer.on("starting:status", (_e, status) => {
  const text = typeof status?.text === "string" ? status.text.slice(0, 200) : null;
  const fraction = typeof status?.fraction === "number" && Number.isFinite(status.fraction) ? Math.max(0, Math.min(1, status.fraction)) : null;
  const apply = () => {
    const cancel = document.getElementById("cancel");
    if (cancel) cancel.hidden = status?.cancel !== true;
    const line = document.querySelector("[role=status]");
    const bar = document.getElementById("progress");
    const working = document.getElementById("working");
    if (line && text) line.textContent = text;
    if (bar && working) {
      bar.hidden = fraction === null;
      working.hidden = fraction !== null;
      if (fraction !== null) bar.value = fraction;
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
  else apply();
});

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("cancel")?.addEventListener("click", () => ipcRenderer.send("starting:quit"));
});

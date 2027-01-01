// first: what this Mac remembers moves to its boothsync: names before anything reads it
import "./lib/renameKeys";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { desktop } from "./lib/desktop";
import { watchFocusRing } from "./lib/focusRing";
import { logErrors } from "./lib/logErrors";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/ui.css";
import "./styles/sync.css";
import "./styles/sets.css";
import "./styles/panels.css";
import "./styles/clips.css";
import "./styles/export.css";
import "./styles/markers.css";
import "./styles/pickers.css";
import "./styles/colour.css";
import "./styles/music.css";
import "./styles/angles.css";

// the desktop app: BoothSync's top bar is the window's title bar (styles: html.is-app)
if (desktop()) document.documentElement.classList.add("is-app");

logErrors();
watchFocusRing();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

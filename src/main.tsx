import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { initI18n } from "./i18n";
import "./index.css";

// A wallpaper chosen on this device is put back before the first paint (no code is loaded unless one was ever chosen).
try {
  if (localStorage.getItem("relay.wallpaper.local"))
    void import("./lib/wallpaperLocal").then((m) => m.applySavedWall());
} catch {
  /* storage blocked */
}

// Load the chosen language (Arabic and French are separate chunks) before the first paint.
void initI18n().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);

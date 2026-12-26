// First: shared code that builds sentences must have the page's translator before anything is evaluated.
import "./i18n/install";
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./components/controls/controls.css";
// Last of the stylesheets: its narrow-window rules win over the pages' and the shell's at equal weight.
import "./compact-layout.css";
import { TooltipProvider } from "./components/controls";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { markStale } from "./stale-build";
import { UpdateNotice } from "./components/UpdateNotice";
import { DemoBanner } from "./components/DemoBanner";
// The last import, so that the phone layout wins over the desktop rules of the same weight.
import "./mobile.css";

// Vite reports a code-split file that failed to load; after an update that means this tab is stale.
// The failure still reaches the caller's fallback; the notice offers a reload instead of forcing one.
window.addEventListener("vite:preloadError", () => markStale());

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {/* Outside the error boundary: a page that crashed still says its data was made up. */}
    <DemoBanner />
    <ErrorBoundary where="the dashboard">
      <TooltipProvider delay={400}>
        <App />
        <UpdateNotice />
      </TooltipProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);

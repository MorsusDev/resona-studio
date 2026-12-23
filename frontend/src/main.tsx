import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import { App } from "./App";
import { ObsOverlayView } from "./components/ObsOverlayView";
import { TabletCompanionView } from "./components/TabletCompanionView";

function resolveRootView(): React.ReactNode {
  const params = new URLSearchParams(window.location.search);
  const mode = (params.get("mode") || "").toLowerCase();
  const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
  if (mode === "overlay" || path === "/overlay") {
    return <ObsOverlayView />;
  }
  if (mode === "companion" || path === "/companion") {
    return <TabletCompanionView />;
  }
  return <App />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{resolveRootView()}</React.StrictMode>
);

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { DriveUpApiProvider } from "./api/ApiContext";
import { createDriveUpApiFromEnv } from "./api";
import "./index.css";
import { installViewportSizing } from "./lib/viewport";
import { isNativeApp } from "./lib/native";
installViewportSizing();

const api = createDriveUpApiFromEnv();

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (
  import.meta.env.DEV &&
  !isNativeApp() &&
  new URLSearchParams(window.location.search).get("growthPreview") === "1"
) {
  const { default: GrowthPreview } = await import("./components/GrowthPreview");
  root.render(
    <React.StrictMode>
      <GrowthPreview />
    </React.StrictMode>,
  );
} else if (isNativeApp()) {
  const { renderNativeAuth } = await import("./auth/nativeEntry");
  renderNativeAuth(root, api);
} else if (import.meta.env.VITE_DRIVEUP_SOCIAL_AUTH === "true") {
  const { renderSocialAuth } = await import("./auth/socialEntry");
  renderSocialAuth(root, api);
} else
  root.render(
    <React.StrictMode>
      <DriveUpApiProvider api={api}>
        <App />
      </DriveUpApiProvider>
    </React.StrictMode>,
  );

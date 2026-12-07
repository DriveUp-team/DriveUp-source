import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import SavedRoutesPreview from "../src/preview/SavedRoutesPreview";
import { DriveUpApiProvider } from "../src/api/ApiContext";
import { createDriveUpApiFromEnv } from "../src/api";
const api = createDriveUpApiFromEnv();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <DriveUpApiProvider api={api}>
      <SavedRoutesPreview />
    </DriveUpApiProvider>
  </React.StrictMode>,
);

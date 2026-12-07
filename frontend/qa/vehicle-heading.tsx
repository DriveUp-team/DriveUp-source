import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import VehicleHeadingPreview from "../src/preview/VehicleHeadingPreview";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <VehicleHeadingPreview />
  </React.StrictMode>,
);

import ReactDOM from "react-dom/client";
import { createDriveUpApiFromEnv } from "../src/api";
import { renderSocialAuth } from "../src/auth/socialEntry";
import "../src/index.css";
renderSocialAuth(
  ReactDOM.createRoot(document.getElementById("root")!),
  createDriveUpApiFromEnv(),
);

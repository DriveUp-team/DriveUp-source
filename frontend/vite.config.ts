import { defineConfig } from "vite";

import react from "@vitejs/plugin-react";

import tailwindcss from "@tailwindcss/vite";

import { fileURLToPath, URL } from "node:url";
import { handoffFiles, teamProxy } from "./dev/handoff";
import { memberAuthConfig } from "./dev/memberAuth";

const apiTarget = process.env.DRIVEUP_API_PROXY || "http://127.0.0.1:8000";
const accountTarget =
  process.env.DRIVEUP_ACCOUNT_PROXY || "http://127.0.0.1:8011";
const teamSession = Boolean(process.env.DRIVEUP_TEAM_SESSION_COOKIE);

export default defineConfig({
  cacheDir:
    process.env.DRIVEUP_NATIVE_QA === "true"
      ? "node_modules/.vite-native-qa"
      : "node_modules/.vite",
  plugins: [react(), tailwindcss(), handoffFiles(), memberAuthConfig()],
  ...(process.env.DRIVEUP_ANDROID_HANDOFF === "true"
    ? {
        build: {
          rollupOptions: {
            input: {
              main: fileURLToPath(new URL("./index.html", import.meta.url)),
              handoff: fileURLToPath(
                new URL("./qa/handoff-routes.html", import.meta.url),
              ),
              chick: fileURLToPath(
                new URL("./qa/vehicle-heading.html", import.meta.url),
              ),
            },
          },
        },
      }
    : {}),

  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },

  server: {
    // Native-origin transport doubles cannot connect the dev-server logging socket.
    ...(process.env.DRIVEUP_NATIVE_QA === "true"
      ? { forwardConsole: false }
      : {}),
    host: "127.0.0.1",
    port: Number(process.env.PORT || 5173),
    strictPort: true,
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/data/private/**",
        "**/private/**",
      ],
    },
    proxy: {
      "/growth-preview-api": {
        target: "http://127.0.0.1:8001",
        rewrite: (path) =>
          path === "/growth-preview-api/health"
            ? "/health"
            : path.replace(/^\/growth-preview-api/, "/api/v1"),
      },
      "/account": teamSession
        ? teamProxy(apiTarget)
        : {
            target: accountTarget,
            rewrite: (path) => path.replace(/^\/account(?=\/)/, ""),
          },
      "/api": teamProxy(apiTarget),
      "/health": teamProxy(apiTarget),
      "/auth-check": { target: "http://127.0.0.1:8011" },
    },
  },

  preview: { host: "127.0.0.1", port: 4173 },
});

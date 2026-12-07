// Real saved road/guide data, simulated positions and silent speech only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
  // The user chose Anseong for routine tests. Other regions require an explicit override.
  const input =
    process.env.DRIVEUP_PRIVATE_LANE_TRIAL ??
    path.resolve(
      __dirname,
      "../../private/lane-data/anseong/public-trial-replay.json",
    );
  assert.ok(
    fs.existsSync(input),
    "Prepare the private Anseong trial input first, or set DRIVEUP_PRIVATE_LANE_TRIAL explicitly",
  );
  const original = fs.readFileSync(input);
  assert.ok(original.length < 1024 * 1024, "Trial exceeds size limit");
  const trial = JSON.parse(original);
  assert.equal(trial.qualification.lane_tts_ready, false);
  assert.ok(trial.qualification.matched_connected_paths > 0);
  const { createServer } = await import("vite");
  const server = await createServer({
    server: { host: "127.0.0.1", port: 18622, strictPort: true },
  });
  server.middlewares.use("/__lane_capture", (_, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(
      "<!doctype html><title>Captured route with simulated fixes</title>",
    );
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({
      headless: true,
      ...(process.platform === "win32" ? { channel: "msedge" } : {}),
    });
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === "http://127.0.0.1:18622"
        ? route.continue()
        : route.abort(),
    );
    await page.goto("http://127.0.0.1:18622/__lane_capture");
    const result = await page.evaluate(async ({ bundle, qualification }) => {
      const { BrowserMemberGuidance } =
        await import("/src/navigation/browserMemberGuidance.ts");
      const { distanceTo } =
        await import("/src/navigation/browserRouteProgress.ts");
      const originalBundle = JSON.stringify(bundle);
      const lines = [];
      let callback,
        watch = false,
        state;
      let now = Date.now();
      Date.now = () => now;
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          speak: (u) => {
            lines.push(u.text);
            queueMicrotask(() => u.dispatchEvent(new Event("end")));
          },
          cancel: () => {},
        },
      });
      navigator.geolocation.watchPosition = (fn) => {
        callback = fn;
        watch = true;
        return 1;
      };
      navigator.geolocation.clearWatch = () => {
        watch = false;
      };
      const attempt = {
        id: bundle.navigation_attempt_id,
        search_id: bundle.search_id,
        route_id: bundle.route_id,
        route_version: bundle.route_version,
        state: "NAVIGATING",
        location_source: "LIVE",
      };
      const engine = new BrowserMemberGuidance(
        {
          get: async () => attempt,
          guidance: async () => bundle,
        },
        { attempt },
        (s) => {
          state = s;
        },
      );
      const settle = async () => {
        for (let i = 0; i < 15; i++) await Promise.resolve();
      };
      const emit = async (point) => {
        now += 1000;
        if (watch)
          callback({
            timestamp: now,
            coords: { ...point, accuracy: 1, speed: 5, heading: null },
          });
        await settle();
      };
      let checks = 0;
      const check = (value, message) => {
        if (!value) throw Error(message);
        checks++;
      };
      try {
        check(
          !qualification.lane_tts_ready,
          "Incomplete source must not become confirmed lane evidence",
        );
        const contexts = qualification.research_candidates
          .map((item) => item.map_context)
          .filter(Boolean);
        if (contexts.length) {
          check(
            contexts.some((c) => c.mapped_arrow_supports_requested_turn),
            "Recorded arrow evidence reaches the source qualification",
          );
          check(
            contexts.every(
              (c) =>
                !c.physical_lane_start_verified &&
                !c.lane_change_permission_verified,
            ),
            "Arrow or dotted line does not establish a lane-change interval",
          );
          check(
            contexts.some((c) => c.regulatory_signs_without_subtype > 0),
            "Keep missing regulatory sign content visible in this Anseong capture",
          );
        }
        const intervals = qualification.research_candidates
          .map((item) => item.mapped_approach_interval)
          .filter(Boolean);
        if (intervals.length) {
          check(
            intervals.every(
              (span) =>
                span.end_progress_m > span.start_progress_m &&
                span.length_on_selected_route_m > 0,
            ),
            "Duplicate vertices must not become a zero-length preparation interval",
          );
          check(
            intervals.every(
              (span) =>
                !span.is_physical_lane_start && !span.is_lane_change_permission,
            ),
            "Mapped approach distances do not authorize lane changes",
          );
        }
        engine.start();
        await settle();
        // No setLanePreparations: the source comparison did not verify all gates.
        await emit(bundle.geometry[0]);
        await emit(bundle.geometry[0]);
        await emit(bundle.geometry[0]);
        let travelled = 0;
        for (let i = 1; i < bundle.geometry.length; i++) {
          const a = bundle.geometry[i - 1],
            b = bundle.geometry[i];
          const length = distanceTo(a, b);
          const steps = Math.max(1, Math.ceil(length / 5));
          for (let j = 1; j <= steps; j++) {
            if (travelled + (length * j) / steps > bundle.distance_m - 40)
              break;
            await emit({
              latitude: a.latitude + ((b.latitude - a.latitude) * j) / steps,
              longitude:
                a.longitude + ((b.longitude - a.longitude) * j) / steps,
            });
          }
          travelled += length;
          if (travelled > bundle.distance_m - 40) break;
        }
        check(
          state.phase === "navigating",
          "Recorded selected route must remain navigable during replay",
        );
        check(
          lines.some((text) => text.includes("좌회전")),
          "Keep the actual supplier turn instruction",
        );
        check(
          lines.every(
            (text) => !text.includes("차로 변경") && !/91차로/.test(text),
          ),
          "Unverified source must never cause a lane-change instruction",
        );
        const count = lines.length;
        engine.dispose();
        check(!watch, "End must release location subscription");
        await emit(bundle.geometry[0]);
        check(lines.length === count, "No speech after disposal");
        check(
          originalBundle === JSON.stringify(bundle),
          "Keep the selected route and version unchanged",
        );
        return {
          checks,
          source: "REAL_CAPTURE",
          positions: "SIMULATED",
          speech: "SILENT_DOUBLE",
          externalProviderCalls: 0,
          laneChangeInstructions: 0,
        };
      } finally {
        engine.dispose();
      }
    }, trial);
    assert.ok(
      original.equals(fs.readFileSync(input)),
      "Private source must stay unchanged",
    );
    console.log(JSON.stringify(result));
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

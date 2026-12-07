const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

// The static handoff serves compiled assets, so test the math without requesting
// development-only TypeScript URLs from the browser.
async function checkNavigationMath() {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root: path.resolve(__dirname, ".."),
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
    logLevel: "error",
  });
  try {
    const [{ chickDirection }, { routeSample }, { advanceCameraHeading }] =
      await Promise.all([
        vite.ssrLoadModule("/src/map/chickDirection.ts"),
        vite.ssrLoadModule("/src/navigation/presentation.ts"),
        vite.ssrLoadModule("/src/navigation/cameraFollow.ts"),
      ]);
    const angles = [-1, 359, 360, 22.49, 22.5, 337.5, NaN].map((v) =>
      chickDirection(v),
    );
    assert.deepEqual(angles, [0, 0, 0, 0, 1, 0, 0]);
    assert.equal(chickDirection(90, 90), 0);
    const point = { latitude: 0, longitude: 0 };
    assert.equal(routeSample([], 0), null);
    assert.equal(routeSample([point, point], 1), null);
    assert.equal(
      routeSample([point, { latitude: 0, longitude: 1 }], 1).longitude,
      1,
    );
    let heading = 0;
    for (let i = 0; i < 240; i++) {
      const next = advanceCameraHeading(heading, 90, 1 / 60);
      assert(
        Math.abs(next - heading) <= 55 / 60 + 0.001,
        "Sharp corners must not jump the camera angle",
      );
      heading = next;
    }
    assert(Math.abs(heading - 90) < 0.25);
    const wrap = advanceCameraHeading(359, 1, 1 / 60);
    assert(wrap > 359 && wrap < 360);
    const reverse = advanceCameraHeading(1, 359, 1 / 60);
    assert(reverse < 1 && reverse > 0);
    assert.equal(advanceCameraHeading(10, NaN, 1 / 60), 10);
  } finally {
    await vite.close();
  }
}

// Synthetic coordinates for repeatable UI checks. Never a provider response.
const origin = { latitude: 37.5, longitude: 127 };
const destination = { latitude: 37.51, longitude: 127.01 };
const route = (id, duration, left, mid) => ({
  id,
  duration_sec: duration,
  distance_m: 2500,
  left_turns: left,
  uturns: 0,
  right_turns: 2,
  congestion: null,
  burden_score: null,
  geometry: [origin, mid, destination],
});
const fixture = {
  request: { origin, destination },
  response: {
    mode: "REPLAY",
    status: "OK",
    search_id: null,
    fastest_route_id: "test-fast",
    recommended_route_id: "test-easy",
    reason: "합성 UI 시험 응답",
    warnings: [],
    routes: [
      route("test-fast", 540, 3, { latitude: 37.51, longitude: 127 }),
      route("test-easy", 600, 2, { latitude: 37.5, longitude: 127.01 }),
    ],
  },
};
(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [],
    forbidden = [];
  const tileRequests = [];
  await page.addInitScript(() => {
    window.__qaGpsRequests = 0;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition() {
          window.__qaGpsRequests++;
        },
        watchPosition() {
          window.__qaGpsRequests++;
          return 0;
        },
        clearWatch() {},
      },
    });
  });
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const out = path.resolve(
    __dirname,
    "../../data/private/frontend-workflow-verification",
  );
  await fs.mkdir(out, { recursive: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      /^\/api\/.*(sessions|navigation|rewards|growth)/.test(url.pathname) ||
      /kakao|supabase/.test(url.hostname)
    )
      forbidden.push(url.hostname + url.pathname);
  });
  await page.route("**/__handoff__/routes", (r) =>
    r.fulfill({ json: fixture }),
  );
  // The browser preview must not request a basemap; abort any regression.
  await page.route("https://tile.openstreetmap.org/**", (r) => {
    tileRequests.push(r.request().url());
    return r.abort();
  });
  try {
    await page.goto(base + "/qa/handoff-routes.html");
    await page.getByRole("radio").nth(1).waitFor();
    await page.getByRole("radio").first().click();
    assert.equal(
      await page.getByRole("radio").first().getAttribute("aria-checked"),
      "true",
    );
    await page
      .getByRole("button", { name: "안내 화면 미리보기", exact: true })
      .click();
    assert.equal(
      await page
        .locator("[data-route-preview-id]")
        .getAttribute("data-route-preview-id"),
      "test-fast",
    );
    await page.locator(".guidance-map-placeholder").waitFor();
    assert.equal(await page.locator(".guidance-canvas").count(), 0);
    assert.equal(
      await page.locator(".osm-replay-map, .web-replay-map").count(),
      0,
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
    );
    await page
      .getByRole("button", { name: "가상 이동 재생", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        Number(document.querySelector("[data-progress]").dataset.progress) >
        0.005,
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "true",
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
    );
    await page.getByText("시연 상태 설정", { exact: true }).click();
    for (const [label, value] of [
      ["위치 확인", "locating"],
      ["재탐색", "rerouting"],
      ["연결 실패", "offline"],
    ]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      assert.equal(
        await page
          .locator("[data-guidance-state]")
          .getAttribute("data-guidance-state"),
        value,
      );
      assert.equal(
        await page.locator(".chick-marker").getAttribute("data-moving"),
        "false",
      );
      assert(
        await page
          .getByRole("button", { name: "가상 이동 재생", exact: true })
          .isDisabled(),
      );
      const before = await page
        .locator("[data-progress]")
        .getAttribute("data-progress");
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator("[data-progress]").getAttribute("data-progress"),
        before,
      );
    }
    await page.getByRole("button", { name: "다시 시도", exact: true }).click();
    assert.equal(
      await page
        .locator("[data-guidance-state]")
        .getAttribute("data-guidance-state"),
      "locating",
    );
    await page.getByRole("button", { name: "안내 중", exact: true }).click();
    await page
      .getByRole("button", { name: "가상 이동 재생", exact: true })
      .click();
    await page.screenshot({
      path: path.join(out, "guidance.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "도착", exact: true }).click();
    assert.equal(
      await page.locator("[data-progress]").getAttribute("data-progress"),
      "1",
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "false",
    );
    // Reaching the end must expose a restart; users should not need scenario controls.
    await page.getByText("시연 상태 설정", { exact: true }).click();
    await page.getByRole("button", { name: "처음부터 다시 재생" }).click();
    await page.waitForFunction(() => {
      const value = Number(
        document.querySelector("[data-progress]").dataset.progress,
      );
      return value > 0 && value < 0.1;
    });
    await page.getByRole("button", { name: "일시정지", exact: true }).click();
    const paused = await page
      .locator("[data-progress]")
      .getAttribute("data-progress");
    await page.waitForTimeout(150);
    assert.equal(
      await page.locator("[data-progress]").getAttribute("data-progress"),
      paused,
    );
    await page.getByRole("slider", { name: "재생 위치" }).press("End");
    await page.getByRole("button", { name: "처음부터 다시 재생" }).waitFor();
    await page.getByRole("slider", { name: "재생 위치" }).press("Home");
    await page
      .getByRole("button", { name: "가상 이동 재생", exact: true })
      .waitFor();
    const spriteLoaded = await page
      .locator(".chick-sprite")
      .evaluate(async (element) => {
        const match = getComputedStyle(element).backgroundImage.match(
          /^url\(["']?(.*?)["']?\)$/,
        );
        if (!match) return false;
        const image = new Image();
        image.src = match[1];
        await image.decode();
        return image.naturalWidth > 0 && image.naturalHeight > 0;
      });
    assert(spriteLoaded, "replay mascot image must decode");
    for (const [width, height] of [
      [320, 640],
      [390, 844],
      [844, 390],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      const bounds = await page.evaluate(() => {
        const rect = (selector) => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return {
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          };
        };
        return {
          play: rect(".guidance-play"),
          slider: rect(".guidance-progress input"),
          map: rect(".guidance-map-placeholder"),
          chick: rect(".chick-marker"),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(bounds.overflow, false);
      for (const target of [bounds.play, bounds.slider, bounds.chick]) {
        assert(
          target.top >= 0 && target.bottom <= height,
          `visible controls/mascot at ${width}x${height}`,
        );
        assert(target.left >= 0 && target.right <= width);
      }
      assert(bounds.map.height >= 120 && bounds.chick.width === 50);
      const dx =
        (bounds.chick.left +
          bounds.chick.right -
          bounds.map.left -
          bounds.map.right) /
        2;
      const dy =
        (bounds.chick.top +
          bounds.chick.bottom -
          bounds.map.top -
          bounds.map.bottom) /
        2;
      assert(
        Math.abs(dx) < 1 && Math.abs(dy) < 1,
        `Marker offset at ${width}x${height}: (${dx}, ${dy})`,
      );
      assert.equal(
        await page.locator(".chick-marker").getAttribute("data-direction"),
        "0",
      );
      await page.screenshot({
        path: path.join(out, `navigation-${width}.png`),
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 320, height: 640 });
    assert.deepEqual(tileRequests, []);
    assert.equal(await page.evaluate(() => window.__qaGpsRequests), 0);
    await page.getByText("시연 상태 설정", { exact: true }).click();
    await page.getByRole("button", { name: "연결 실패", exact: true }).click();
    const playBounds = await page.locator(".guidance-play").boundingBox();
    assert(
      playBounds.y + playBounds.height <= 640,
      "replay action stays visible with expanded recovery states",
    );
    await page.screenshot({
      path: path.join(out, "navigation-small-offline.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "경로 비교로 돌아가기", exact: true })
      .click();
    assert.equal(
      await page.getByRole("radio").first().getAttribute("aria-checked"),
      "true",
    );
    // Shared comparison component still renders absent metrics as unknown.
    await page
      .getByRole("button", { name: "안내 화면 미리보기", exact: true })
      .click();
    await page.getByRole("slider", { name: "재생 위치" }).press("End");
    await page
      .getByRole("heading", { name: "재생 경로 끝에 도착했어요" })
      .waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "주행 결과" }).count(),
      0,
    );
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    await page.getByRole("heading", { name: "주행 결과" }).waitFor();
    await page.getByText("+0 XP", { exact: true }).waitFor();
    const firstPlan = await page.locator(".trip-plan-values").innerText();
    await page.getByRole("button", { name: "아바타 상세 보기" }).click();
    await page.getByRole("heading", { name: "아바타 상세" }).waitFor();
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    await page.getByRole("heading", { name: "주행 결과" }).waitFor();
    await page
      .getByRole("button", { name: "경로 비교로 돌아가기", exact: true })
      .click();
    assert.equal(
      await page.getByRole("radio").first().getAttribute("aria-checked"),
      "true",
    );
    await page.getByText("선택한 경로 자세히", { exact: true }).click();
    assert(
      (await page.locator(".route-choice-details").innerText()).includes(
        "정보 없음",
      ),
    );
    for (const [width, height] of [
      [320, 740],
      [390, 844],
      [844, 390],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    // A second completed replay has a different plan. Use the result link to
    // enter the main app and verify both stored results, newest first.
    await page.getByRole("radio").nth(1).click();
    await page
      .getByRole("button", { name: "안내 화면 미리보기", exact: true })
      .click();
    await page.getByRole("slider", { name: "재생 위치" }).press("End");
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    await page
      .getByRole("heading", { name: "주행 결과", exact: true })
      .waitFor();
    const secondPlan = await page.locator(".trip-plan-values").innerText();
    assert.notEqual(secondPlan, firstPlan);
    await page
      .getByRole("link", { name: "주행 기록 보기", exact: true })
      .click();
    const historyRows = page.locator(".trip-history-row");
    await historyRows.nth(1).waitFor();
    assert.equal(await historyRows.count(), 2);
    for (const [i, plan] of [secondPlan, firstPlan].entries()) {
      await historyRows.nth(i).click();
      await page
        .getByRole("heading", { name: "주행 결과", exact: true })
        .waitFor();
      assert.equal(await page.locator(".trip-plan-values").innerText(), plan);
      await page.getByText("+0 XP", { exact: true }).waitFor();
      await page
        .getByRole("button", { name: "주행 기록 목록으로", exact: true })
        .click();
      await historyRows.nth(1).waitFor();
      assert.equal(
        await page
          .getByRole("tab", { name: "주행 기록" })
          .getAttribute("aria-selected"),
        "true",
      );
    }
    await page.goto(base + "/qa/vehicle-heading.html");
    for (let i = 0; i < 8; i++) {
      await page
        .getByRole("button", { name: `${i * 45}°`, exact: true })
        .click();
      await page.waitForFunction(
        (value) =>
          document.querySelector(".chick-marker").dataset.direction ===
          String(value),
        i,
      );
      assert.equal(
        await page.locator(".chick-marker").getAttribute("data-direction"),
        String(i),
      );
    }
    await page
      .getByRole("button", { name: "진행 방향 따라가기", exact: true })
      .click();
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
    );
    await page.getByRole("button", { name: "경로 재생", exact: true }).click();
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "true",
    );
    const sprite = page.locator(".chick-sprite");
    const frame = await sprite.evaluate(
      (e) => getComputedStyle(e).backgroundPositionX,
    );
    await page.waitForFunction(
      (value) =>
        getComputedStyle(document.querySelector(".chick-sprite"))
          .backgroundPositionX !== value,
      frame,
    );
    await page.getByRole("button", { name: "일시정지", exact: true }).click();
    assert.equal(
      await sprite.evaluate((e) => getComputedStyle(e).animationName),
      "none",
    );
    await page.getByRole("button", { name: "경로 재생", exact: true }).click();
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await sprite.evaluate((e) => getComputedStyle(e).animationName),
      "none",
    );
    await checkNavigationMath();
    assert.deepEqual(tileRequests, []);
    assert.equal(await page.evaluate(() => window.__qaGpsRequests), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(forbidden, []);
    console.log(
      "PASS: shared comparison, selected route continuity, map-free forward-facing replay, five guidance states, pause/retry/end, saved results reopened from standalone replay, 8 directions, camera-relative sprite, animated frames, reduced motion, responsive widths; tile/provider/session/GPS calls=0 (synthetic UI)",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

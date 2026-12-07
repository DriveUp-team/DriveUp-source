// Synthetic coordinates and browser permission doubles. Never reads real device location.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.addInitScript(() => {
      window.locationTestMode = "success";
      window.locationTestCalls = 0;
      Object.defineProperty(navigator, "geolocation", {
        value: {
          getCurrentPosition(success, error, options) {
            window.locationTestCalls++;
            window.locationTestOptions = options;
            const position = {
              coords: { latitude: 37.5665, longitude: 126.978, accuracy: 12 },
              timestamp: Date.now(),
            };
            switch (window.locationTestMode) {
              case "pending":
                window.resolveLocationTest = () => success(position);
                return;
              case "denied":
                error({ code: 1 });
                return;
              case "timeout":
                error({ code: 3 });
                return;
              case "unavailable":
                error({ code: 2 });
                return;
              case "inaccurate":
                position.coords.accuracy = 5000;
                break;
              case "stale":
                position.timestamp -= 60000;
                break;
              case "invalid":
                position.coords.latitude = NaN;
                break;
            }
            success(position);
          },
        },
      });
    });
    let searches = 0,
      compares = 0;
    const errors = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (!["localhost", "127.0.0.1"].includes(url.hostname))
        return route.abort();
      if (url.pathname === "/api/v1/preferences")
        return route.fulfill({
          json: {
            left_turn: 2,
            uturn: 3,
            congestion: 2,
            max_extra_minutes: 10,
          },
        });
      if (url.pathname === "/api/v1/places") {
        searches++;
        return route.fulfill({
          json: {
            mode: "REAL",
            items: [
              {
                id: "manual-place",
                name: "직접 선택한 장소",
                address: "합성 시험 장소",
                latitude: 37.5,
                longitude: 127.1,
              },
            ],
          },
        });
      }
      if (url.pathname === "/api/v1/routes/analyze") {
        compares++;
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const entry = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5181";
    async function home(mode) {
      await page.goto(entry);
      await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
      await page.evaluate((m) => {
        window.locationTestMode = m;
      }, mode);
      assert.equal(await page.evaluate(() => window.locationTestCalls), 0);
    }
    const locate = () =>
      page.getByRole("button", { name: /현재 위치 사용/ }).click();
    await home("success");
    await locate();
    await page
      .getByRole("status")
      .filter({ hasText: "출발지로 설정했어요" })
      .waitFor();
    assert.match(
      await page
        .getByRole("button", { name: "출발지", exact: true })
        .innerText(),
      /현재 위치/,
    );
    assert.match(
      await page
        .getByRole("button", { name: "출발지", exact: true })
        .innerText(),
      /12m/,
    );
    assert.equal(
      await page.getByText("시연용 선택지예요.", { exact: false }).count(),
      0,
    );
    assert.deepEqual(await page.evaluate(() => window.locationTestOptions), {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000,
    });
    assert.equal(
      await page.evaluate(() =>
        [...Object.values(localStorage), ...Object.values(sessionStorage)].some(
          (v) =>
            v.includes("browser-current-location") || v.includes("37.5665"),
        ),
      ),
      false,
    );
    for (const [mode, message] of [
      ["denied", "위치 권한이 허용되지"],
      ["timeout", "확인 시간이 초과"],
      ["unavailable", "기기 위치를 받지"],
      ["inaccurate", "위치 오차가 약 5,000m"],
      ["stale", "초 전 위치여서"],
      ["invalid", "올바른 위치 좌표를 주지"],
    ]) {
      await home(mode);
      await locate();
      await page.getByRole("status").filter({ hasText: message }).waitFor();
      assert.match(
        await page
          .getByRole("button", { name: "출발지", exact: true })
          .innerText(),
        /출발지를 선택하세요/,
      );
    }
    await home("pending");
    await locate();
    await page
      .getByRole("button", { name: "위치 요청 취소", exact: true })
      .click();
    await page.evaluate(() => window.resolveLocationTest());
    assert.match(
      await page
        .getByRole("button", { name: "출발지", exact: true })
        .innerText(),
      /출발지를 선택하세요/,
    );
    await locate(); // still pending: now replace by a user-selected place.
    await page.getByRole("button", { name: "출발지", exact: true }).click();
    await page.getByRole("textbox").fill("직접 선택한 장소");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.locator('button[data-place-name="직접 선택한 장소"]').click();
    await page.evaluate(() => window.resolveLocationTest());
    assert.match(
      await page
        .getByRole("button", { name: "출발지", exact: true })
        .innerText(),
      /직접 선택한 장소/,
    );
    assert.equal(searches, 1);
    assert.equal(compares, 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: click-only device-location adapter, success/errors/quality, no fixed fallback or persistence, cancellation and late result rejection, manual search preserved; synthetic browser location, zero live Local/Directions calls",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

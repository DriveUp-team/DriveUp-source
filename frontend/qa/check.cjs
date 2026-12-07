const { chromium } = require("playwright");
const assertImages = require("./assert-images.cjs");
const assertActionSurfaces = require("./assert-action-surfaces.cjs");
const assert = require("node:assert/strict");

async function seedCompletedTrip(page, number) {
  // Real history encoding, synthetic trip. The guest preview has no live navigation service.
  await page.evaluate(async (n) => {
    const { newTripHistoryId, TripHistoryStore } =
      await import("/src/lib/tripHistory.ts");
    const store = new TripHistoryStore("mock", () => window.localStorage);
    store.saveTrip({
      id: newTripHistoryId(),
      endedAt: Date.UTC(2026, 0, n),
      originName: "서울시청",
      destinationName: "강남역 " + n,
      route: {
        label: "후보 A",
        duration_sec: 600,
        distance_m: 3200,
        left_turn_count: 2,
        uturn_count: 0,
      },
      finish: {
        locationSource: "LIVE",
        usedReplay: false,
        progress: 1,
        elapsedSec: 600,
        replayEndReached: false,
      },
    });
  }, number);
}

async function checkLicenseHintSettings(page, start) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const menu = page.getByRole("navigation", { name: "주요 메뉴" });
  const hint = menu.getByRole("button", { name: "이번 실행 동안 운전면허 안내 닫기" });
  const license = menu.getByRole("button", { name: "운전면허", exact: true });
  const hintSwitch = page.getByRole("switch", { name: "운전면허 안내 말풍선" });
  const hideTab = page.getByRole("switch", { name: "운전면허 탭 숨기기" });

  async function openSettings() {
    await button("내 정보").click();
    await button("환경 설정").click();
  }
  async function returnHome() {
    await button("내 정보로 돌아가기").click();
    await button("홈").click();
    assert.equal(await button("홈").getAttribute("aria-current"), "page");
  }
  async function relaunch() {
    await page.reload();
    await start.click();
    assert.equal(await button("홈").getAttribute("aria-current"), "page");
  }

  // Closing the hint only lasts until this app document is reloaded.
  await hint.press("Enter");
  await hint.waitFor({ state: "detached" });
  await button("기록").click();
  await button("홈").click();
  await license.waitFor();
  assert.equal(await hint.count(), 0);
  await relaunch();
  await hint.waitFor();

  await openSettings();
  assert.equal(await hintSwitch.isChecked(), true);
  await hintSwitch.click();
  assert.equal(await hintSwitch.isChecked(), false);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("driveup.licenseHint.enabled")),
    "false",
  );
  await returnHome();
  await license.waitFor();
  assert.equal(await hint.count(), 0);
  await relaunch();
  await license.waitFor();
  assert.equal(await hint.count(), 0);
  await openSettings();
  assert.equal(await hintSwitch.isChecked(), false);
  await hintSwitch.click();
  assert.equal(await hintSwitch.isChecked(), true);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("driveup.licenseHint.enabled")),
    "true",
  );
  await returnHome();
  await hint.waitFor();
  await relaunch();
  await hint.waitFor();

  // A hidden tab suppresses even an enabled hint, without overwriting the preference.
  await openSettings();
  await hideTab.click();
  assert.equal(await hideTab.isChecked(), true);
  await returnHome();
  assert.equal(await license.count(), 0);
  assert.equal(await hint.count(), 0);
  await relaunch();
  assert.equal(await license.count(), 0);
  assert.equal(await hint.count(), 0);
  await openSettings();
  assert.equal(await hideTab.isChecked(), true);
  await hideTab.click();
  assert.equal(await hintSwitch.isChecked(), true);
  await returnHome();
  await hint.waitFor();
}

(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    const page = await browser.newPage({
      permissions: ["geolocation"],
    });
    await page.addInitScript(() => {
      window.qaOneShotLocations = 0;
      const deliver = (success) =>
        window.setTimeout(
          () =>
            success({
              coords: {
                latitude: 37.5663,
                longitude: 126.9779,
                accuracy: 5,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
              },
              timestamp: Date.now(),
            }),
          0,
        );
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition(success) {
            window.qaOneShotLocations++;
            deliver(success);
          },
          watchPosition: deliver,
          clearWatch: (watch) => window.clearTimeout(watch),
        },
      });
    });
    const origin = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function capture(label) {
      await assertImages(page);
      assert.equal(
        await page.getByRole("button", { name: "", exact: true }).count(),
        0,
        label + " controls have accessible names",
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        label + " fits the viewport",
      );
      await page.screenshot({
        path: "qa/" + label + ".png",
        animations: "disabled",
        fullPage: true,
      });
    }

    for (const [name, width, height, count] of [
      ["desktop", 1440, 900, 1],
      ["mobile", 390, 844, 2],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(origin);
      if (name === "desktop") {
        // Simulate upgrading from a version with permanent dismissal.
        await page.evaluate(() => localStorage.setItem("driveup.licenseHint.dismissed", "true"));
      }
      await seedCompletedTrip(page, count);
      await page.reload();
      await page.evaluate(() => document.fonts.ready);
      const start = button("로그인 없이 시작하기");
      await start.waitFor();
      assert.equal(await page.evaluate(() => window.qaOneShotLocations), 0);
      await assertActionSurfaces(page);
      await capture(name + "-welcome");
      await start.click();
      const hint = button("이번 실행 동안 운전면허 안내 닫기");
      await hint.waitFor();
      if (name === "desktop") {
        await checkLicenseHintSettings(page, start);
        console.log("PASS license hint lifetime, persisted settings and hidden tab");
      }
      await hint.click();
      await hint.waitFor({ state: "detached" });
      await page.getByText("출발 · 현재 위치", { exact: true }).waitFor();
      await capture(name + "-home");
      await button("목적지").click();
      await page.getByRole("textbox").fill("강남역");
      await button("검색").click();
      await page
        .locator("button[data-place-name]")
        .filter({ hasText: "강남역" })
        .first()
        .click();
      await button("나에게 맞는 길 찾기").click();
      const candidates = page.getByRole("radio");
      await candidates.first().waitFor();
      assert.ok(await page.evaluate(() => window.qaOneShotLocations > 0));
      assert.ok((await candidates.count()) >= 2);
      const choice =
        name === "desktop" ? candidates.last() : candidates.first();
      await choice.click();
      assert.equal(await choice.isChecked(), true);
      await capture(name + "-compare");
      await button("선택한 경로 확인").click();
      await page.getByRole("heading", { name: "선택 경로 상세" }).waitFor();
      await page.getByRole("region", { name: "선택 경로 요약" }).waitFor();
      assert.ok(
        await button("안내 시작").isDisabled(),
        "mock routes cannot start live navigation",
      );
      assert.equal(await button("가상 이동 미리보기").count(), 0);
      await capture(name + "-detail");
      await button("이전 화면으로").click();
      await button("이전 화면으로").click();
      await button("기록").click();
      await page.getByRole("tab", { name: "주행 기록" }).click();
      const rows = page.locator(".trip-history-row");
      await rows.first().waitFor();
      assert.equal(await rows.count(), count);
      await capture(name + "-trip-history");
      for (let i = 0; i < count; i++) {
        assert.match(
          await rows.nth(i).innerText(),
          new RegExp("강남역 " + (count - i)),
        );
        await rows.nth(i).click();
        const result = page.getByRole("region", { name: "주행 결과", exact: true });
        await result.waitFor();
        const details = await result.innerText();
        assert.equal(await page.locator(".trip-save-status").count(), 0);
        await button("아바타 상세 보기").click();
        await button("이전 화면으로").click();
        assert.equal(await result.innerText(), details);
        await button("주행 기록 목록으로").click();
        assert.equal(await rows.count(), count);
      }
      await page.getByRole("tab", { name: "업적", exact: true }).click();
      await capture(name + "-growth");
      await button("내 정보").click();
      await button("환경 설정").click();
      await page
        .getByRole("heading", { name: "환경 설정", exact: true })
        .waitFor();
      const notice = page.getByRole("switch", {
        name: "주행 기록 저장",
        exact: true,
      });
      assert.equal(
        await notice.getAttribute("aria-checked"),
        name === "desktop" ? "true" : "false",
      );
      if (name === "desktop") await notice.click();
      assert.equal(await notice.getAttribute("aria-checked"), "false");
      await capture(name + "-notification-settings");
      await button("내 정보로 돌아가기").click();
      await capture(name + "-account");
      console.log(
        "PASS " +
          name +
          ": GPS origin, destination, route selection/detail, saved history and settings",
      );
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(origin);
    await page.locator(".screen-enter").waitFor();
    assert.equal(
      await page
        .locator(".screen-enter")
        .evaluate((n) => getComputedStyle(n).animationName),
      "none",
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

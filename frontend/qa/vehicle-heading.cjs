const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 1000 },
  });
  const errors = [],
    provider = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/kakao|supabase/.test(new URL(r.url()).hostname))
      provider.push(r.url());
  });
  const dir = path.join(__dirname, "../../data/private/vehicle-preview");
  fs.mkdirSync(dir, { recursive: true });
  try {
    await page.goto(
      (process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173") +
        "/qa/vehicle-heading.html",
    );
    await page.getByRole("heading", { name: "미리보기 설정" }).waitFor();
    await page.getByRole("button", { name: "90°", exact: true }).click();
    await page.waitForFunction(
      () =>
        Number(document.querySelector("[data-rotation]").dataset.rotation) ===
        90,
    );
    await page.getByRole("button", { name: "경로 재생", exact: true }).click();
    const start = await page
      .getByTestId("vehicle-position")
      .getAttribute("data-y");
    await page.waitForFunction(
      (y) =>
        document.querySelector('[data-testid="vehicle-position"]').dataset.y !==
        y,
      start,
    );
    await page.getByRole("button", { name: "일시정지", exact: true }).click();
    await page
      .getByRole("button", { name: "진행 방향 따라가기", exact: true })
      .click();
    assert.equal(
      await page.locator(".vehicle-map").getAttribute("data-camera"),
      "heading",
    );
    await page
      .getByRole("button", { name: "위치 수신이 끊기면?", exact: true })
      .click();
    assert.equal(await page.locator(".vehicle-marker--uncertain").count(), 1);
    await page
      .getByRole("button", { name: "위치 다시 받기", exact: true })
      .click();
    await page.getByRole("button", { name: "북쪽 고정", exact: true }).click();
    await page.getByRole("button", { name: "90°", exact: true }).click();
    await page.waitForTimeout(350);
    await page.screenshot({
      path: path.join(dir, "desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: path.join(dir, "mobile.png"),
      fullPage: true,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await page
        .locator(".vehicle-marker__heading")
        .evaluate((e) => getComputedStyle(e).transitionDuration),
      "0s",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(provider, []);
    console.log(
      "PASS: heading, moving replay, pause, camera modes, lost-position state, mobile width, reduced motion; provider calls=0",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { pullRecords } = require("./pull-records.cjs");
(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    for (const width of [360, 390, 768]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: true,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `${process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173"}/qa/member-history-fixture.html`,
      );
      const pullHint = page.getByText("아래로 당겨 새로고침", { exact: true });
      await pullHint.waitFor();
      await page
        .getByRole("button", { name: "다시 시도", exact: true })
        .click();
      await page
        .getByRole("button", { name: /가상 이동 종료.*\+0 XP/ })
        .click();
      await page
        .getByRole("heading", { name: "주행 결과", exact: true })
        .waitFor();
      assert.match(await page.locator("body").innerText(), /최종 주행 거리\s+측정 기록 없음/);
      assert.match(
        await page.locator("body").innerText(),
        /\+0 XP\s+가상 이동 보상 제외/,
      );
      await page.evaluate(() =>
        window.dispatchEvent(
          new Event("driveup-back-layer", { cancelable: true }),
        ),
      );
      await page
        .getByRole("heading", { name: "주행 기록", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "이전 기록 더 보기", exact: true })
        .click();
      await page.getByRole("button", { name: /주행 완료.*\+20 XP/ }).click();
      await page
        .locator(".trip-award-total").getByText("+20 XP", { exact: true })
        .waitFor();
      await page.getByText("이 기록에는 총 지급 경험치만 저장돼 있어요.", {exact:true}).waitFor();
      await page
        .getByRole("button", { name: "기록으로 돌아가기", exact: true })
        .click();
      await page.getByRole("button", { name: /주행 완료.*\+25 XP/ }).click();
      await page.getByText("432m (일부 구간)", { exact: true }).waitFor();
      await page.locator(".trip-award-total").getByText("+25 XP", {exact: true}).waitFor();
      const breakdown = page.getByLabel("경험치 지급 내역");
      await breakdown.getByText("목적지 도착", {exact: true}).waitFor();
      await breakdown.getByText("어린이 보호구역 제한속도 준수", {exact: true}).waitFor();
      await breakdown.getByText("+5 XP", {exact: true}).waitFor();
      assert.equal(await breakdown.locator("div").count(), 2);
      await page.getByRole("button", {name: "기록으로 돌아가기", exact: true}).click();
      await page.getByRole("button", { name: /안내 중단/ }).click();
      assert.match(await page.locator("body").innerText(), /지급 기록 없음/);
      assert(!/\+20 XP|레벨업/.test(await page.locator("body").innerText()));
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      assert.equal(overflow, false, `horizontal overflow ${width}`);
      await page
        .getByRole("button", { name: "기록으로 돌아가기", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "주행 기록", exact: true })
        .waitFor();
      const records = page.locator(".record-pull-refresh");
      assert.equal(await pullHint.count(), 0, "the hint stays dismissed");
      const paginated = records.getByRole("button", {
        name: /주행 완료.*\+20 XP/,
      });
      await paginated.waitFor();
      assert(await pullRecords(records, 40));
      assert.equal(
        await paginated.count(),
        1,
        "short pull retains older records",
      );
      assert(await pullRecords(records));
      await paginated.waitFor({ state: "detached" });
      await records
        .getByRole("button", { name: /가상 이동 종료.*\+0 XP/ })
        .waitFor();
      await records
        .getByRole("button", { name: "이전 기록 더 보기", exact: true })
        .waitFor();
      await records.getByRole("button", { name: "이전 기록 더 보기" }).click();
      await paginated.waitFor();
      const keyboardRefresh = records.getByRole("button", {
        name: "새로고침",
        exact: true,
      });
      assert.equal(Math.round((await keyboardRefresh.boundingBox()).width), 1);
      await keyboardRefresh.focus();
      assert((await keyboardRefresh.boundingBox()).width > 1);
      await page.keyboard.press("Enter");
      await paginated.waitFor({ state: "detached" });
      assert.equal(
        await page
          .getByRole("button", { name: "뒤로가기", exact: true })
          .count(),
        0,
      );
      await page.evaluate(() => history.back());
      await page.getByRole("heading", { name: "합성 홈" }).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS member history UI: retry, pagination, first-visit hint, touch/keyboard refresh, detail, replay/reward labels, nested Back, 360/390/768 layouts",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Synthetic guide fixtures; external maps are blocked. This does not prove SDK/tiles.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    for (const width of [360, 390, 768]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (r) =>
        ["127.0.0.1", "localhost"].includes(new URL(r.request().url()).hostname)
          ? r.continue()
          : r.abort(),
      );
      await page.goto(
        `${process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173"}/qa/member-guides-fixture.html`,
      );
      await page
        .getByRole("heading", { name: "합성 출발 안내", exact: true })
        .waitFor();
      assert.equal(
        await page.getByText("저장 경로 재생 안내", { exact: true }).count(),
        1,
      );
      assert.equal(await page.getByTestId("member-replay-map").count(), 1);
      assert.equal(
        await page.getByText("시연 상태 설정", { exact: true }).count(),
        0,
      );
      async function progress(value) {
        await page
          .getByLabel("재생 위치", { exact: true })
          .evaluate((node, next) => {
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "value",
            ).set.call(node, String(next));
            node.dispatchEvent(new Event("input", { bubbles: true }));
            node.dispatchEvent(new Event("change", { bubbles: true }));
          }, value);
      }
      await progress(25);
      await page
        .getByRole("heading", { name: "합성 중간 안내 A", exact: true })
        .waitFor();
      assert.match(
        await page.locator("[data-guidance-state]").innerText(),
        /250m/,
      );
      await progress(60);
      await page
        .getByRole("heading", { name: "합성 중간 안내 B", exact: true })
        .waitFor();
      assert.match(
        await page.locator("[data-guidance-state]").innerText(),
        /200m/,
      );
      await progress(100);
      await page
        .getByRole("heading", { name: "가상 이동이 끝났어요", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "안내 종료", exact: true })
          .count(),
        1,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        ),
        false,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS stored member guide replay: actual guide text order, virtual remaining distance, explicit finish, map container, 360/390/768 layouts (external map blocked)",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

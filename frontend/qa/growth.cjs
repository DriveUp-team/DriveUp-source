const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "msedge",
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
    const snapshot = async (user) => {
      const response = await page.request.get(
        `${base}/growth-preview-api/growth`,
        {
          headers: { "X-Demo-User": user },
        },
      );
      assert.equal(response.status(), 200);
      return response.json();
    };
    for (const [name, width, height] of [
      ["desktop", 1440, 900],
      ["mobile", 390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(`${base}/?growthPreview=1`);
      await page.locator(".gp-level-heading h2").waitFor();
      const before = await snapshot("demo1");
      await page.getByRole("button", { name: "MOCK 완료 확인 · 0 XP" }).click();
      await page
        .getByText("MOCK 완료 기록 저장 · +0 XP", { exact: true })
        .waitFor();
      await page.getByRole("button", { name: "같은 완료 다시 보내기" }).click();
      await page
        .getByText("같은 완료 재요청 · 추가 0 XP", { exact: true })
        .waitFor();
      assert.deepEqual(await snapshot("demo1"), before);
      for (const user of ["demo2", "demo3", "demo1"]) {
        const expected = await snapshot(user);
        const loaded = page.waitForResponse((response) =>
          response.url().endsWith("/growth-preview-api/growth"),
        );
        await page
          .getByRole("combobox", { name: "연습 사용자" })
          .selectOption(user);
        await loaded;
        await page.waitForFunction(
          ({ stage, xp }) => {
            const heading = document.querySelector(".gp-level-heading h2");
            return heading?.textContent === `${stage}${xp} XP`;
          },
          { stage: expected.avatar_stage, xp: expected.xp },
        );
      }
      await page.reload();
      await page.locator(".gp-level-heading h2").waitFor();
      assert.deepEqual(await snapshot("demo1"), before);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: `qa/${name}-growth-connected.png`,
        fullPage: true,
      });
      console.log(
        `${name}: server read, MOCK 0, duplicate 0, account switch, reload PASS`,
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

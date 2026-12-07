// User-facing local flow: no presets in preferences, no internal IDs, no live requests.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { normalCompare, selectPreference } = require("./normal-flow.cjs");
(async () => {
  const out = path.resolve(__dirname, "../../data/private/user_flow");
  await fs.mkdir(out, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
      reducedMotion: "reduce",
    });
    const external = [],
      errors = [];
    let compares = 0;
    await context.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (!["127.0.0.1", "localhost"].includes(u.hostname)) {
        external.push(u.hostname);
        return r.abort();
      }
      return r.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().endsWith("/api/v1/routes/analyze")) compares++;
    });
    await page.goto("http://127.0.0.1:5173/");
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    assert.equal(
      await page.getByLabel("시연 표본", { exact: true }).count(),
      0,
    );
    await page.screenshot({ path: path.join(out, "home.png"), fullPage: true });
    async function profile() {
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page
        .getByRole("button", { name: "내 운전 성향", exact: true })
        .click();
    }
    await profile();
    assert.equal(
      await page
        .getByRole("button", { name: "저장 응답으로 비교", exact: true })
        .count(),
      0,
    );
    await selectPreference(page, "좌회전 부담", "매우 높음");
    await selectPreference(page, "우회전 부담", "낮음");
    await page.getByLabel("추가 허용시간(분)", { exact: true }).fill("5");
    await page.screenshot({
      path: path.join(out, "preferences-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: path.join(out, "preferences-mobile.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "내 성향 저장", exact: true })
      .click();
    assert.equal(compares, 0);
    await page.reload();
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await profile();
    await page
      .getByRole("combobox", { name: "좌회전 부담", exact: true })
      .getByText("매우 높음", { exact: true })
      .waitFor();
    await page
      .getByRole("combobox", { name: "우회전 부담", exact: true })
      .getByText("낮음", { exact: true })
      .waitFor();
    assert.equal(
      await page.getByLabel("추가 허용시간(분)", { exact: true }).inputValue(),
      "5",
    );
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .click();
    await normalCompare(page, "S01");
    assert.equal(compares, 1);
    await page.screenshot({
      path: path.join(out, "compare-mobile.png"),
      fullPage: true,
    });
    assert.equal(
      await page.getByText("좌회전 안내", { exact: true }).count(),
      2,
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        preferences_no_search: true,
        persists_after_reload: true,
        test_ids_hidden: true,
        normal_place_flow: true,
        mobile_overflow: false,
        live_provider_attempts: external.filter(
          (h) => h === "apis-navi.kakaomobility.com",
        ).length,
        pageErrors: errors,
      }),
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

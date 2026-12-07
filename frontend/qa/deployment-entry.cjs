// Run against a production build made with deploy/web.env.example.
// Provider responses are synthetic; external browser requests are blocked.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const base = new URL(process.env.DRIVEUP_UI_URL || "http://127.0.0.1:18574");
  assert.equal(base.hostname, "127.0.0.1");
  assert.equal(base.protocol, "http:");
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    const external = [];
    let healthCalls = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin === "https://unit-test.supabase.co" &&
        url.pathname === "/auth/v1/settings"
      ) {
        return route.fulfill({
          json: { external: { google: false, kakao: false } },
        });
      }
      if (url.origin !== base.origin) {
        external.push(url.origin);
        return route.abort();
      }
      if (url.pathname === "/account/health") {
        healthCalls++;
        return route.fulfill({ json: { authentication: "SUPABASE_USER" } });
      }
      if (url.pathname === "/auth-check/config") {
        return route.fulfill({
          json: {
            url: "https://unit-test.supabase.co",
            publishable_key: "sb_publishable_synthetic",
          },
        });
      }
      return route.continue();
    });
    for (const path of ["/", "/auth/callback?error=access_denied"]) {
      await page.goto(new URL(path, base).href);
      await page
        .getByRole("button", { name: "Google로 로그인", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "카카오로 로그인", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "Google로 로그인", exact: true })
        .click();
      await page
        .getByRole("status")
        .filter({
          hasText: "Google 로그인을 지금 사용할 수 없어요. 다른 로그인 방법을 선택해 주세요.",
        })
        .waitFor();
    }
    assert.ok(healthCalls >= 2);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log(
      "PASS production build: root and OAuth callback use member login; same-origin member API; provider mocked; external requests=0",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Existing React login + App, with provider/API doubles; no real emails/passwords.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { selectPreference } = require("./normal-flow.cjs");
(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const prefs = {
      a: { left_turn: 2, uturn: 3, congestion: 2, max_extra_minutes: 10 },
      b: { left_turn: 1, uturn: 3, congestion: 2, max_extra_minutes: 10 },
    };
    let releaseLogin;
    let loginGate;
    let logouts = 0,
      invalid = false;
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.pathname === "/health")
        return route.fulfill({ json: { authentication: "SUPABASE_USER" } });
      if (url.pathname === "/auth-check/config")
        return route.fulfill({
          json: {
            url: "https://unit-test.supabase.co",
            publishable_key: "sb_publishable_test",
          },
        });
      if (url.hostname === "unit-test.supabase.co") {
        if (url.pathname.endsWith("/token")) {
          if (loginGate) await loginGate;
          if (invalid)
            return route.fulfill({
              status: 400,
              json: {
                code: "invalid_credentials",
                msg: "private-provider-details",
              },
            });
          const who = req.postDataJSON().email.startsWith("a") ? "a" : "b";
          return route.fulfill({ json: { access_token: `test.${who}.token` } });
        }
        if (url.pathname.endsWith("/logout")) {
          assert.equal(url.searchParams.get("scope"), "local");
          logouts++;
          return route.fulfill({ status: 204 });
        }
      }
      if (!["127.0.0.1", "localhost"].includes(url.hostname))
        return route.abort();
      if (url.pathname === "/api/v1/preview-status")
        return route.fulfill({ json: { member_navigation: false } });
      if (url.pathname === "/api/v1/onboarding") {
        const who = req.headers().authorization === "Bearer test.a.token" ? "a" : "b";
        return route.fulfill({ json: { status: "finished", preferences: prefs[who] } });
      }
      if (url.pathname === "/api/v1/avatar")
        return route.fulfill({ json: { avatar_kind: "chick" } });
      if (url.pathname === "/api/v1/preferences") {
        const who =
          req.headers().authorization === "Bearer test.a.token" ? "a" : "b";
        if (req.method() === "PUT") prefs[who] = req.postDataJSON();
        return route.fulfill({ json: prefs[who] });
      }
      return route.continue();
    });
    await page.goto(
      new URL(
        "/qa/email-auth-fixture.html",
        process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173",
      ).href,
    );
    assert.equal(
      await page.getByRole("button", { name: /로그인 없이 시작하기/ }).count(),
      0,
    );
    await page
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "아직 연결 준비" })
      .waitFor();
    const out = path.resolve(__dirname, "../../data/private/auth_web");
    await fs.mkdir(out, { recursive: true });
    await page.screenshot({
      path: path.join(out, "welcome.png"),
      fullPage: true,
    });
    async function login(who) {
      await page
        .getByRole("button", { name: "이메일로 로그인", exact: true })
        .click();
      await page
        .getByLabel("이메일", { exact: true })
        .fill(`${who}@example.invalid`);
      await page.getByLabel("비밀번호", { exact: true }).fill("synthetic-only");
      await page.getByRole("button", { name: "로그인", exact: true }).click();
    }
    async function profile() {
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page
        .getByRole("button", { name: "내 운전 성향", exact: true })
        .click();
    }
    async function logout() {
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page.getByRole("button", { name: "로그아웃", exact: true }).click();
      await page
        .getByRole("button", { name: "이메일로 로그인", exact: true })
        .waitFor();
    }
    loginGate = new Promise((resolve) => { releaseLogin = resolve; });
    await login("a");
    const checking = page.getByRole("status").filter({ hasText: "로그인 확인 중" });
    await checking.locator('[data-mascot="waiting"]').waitFor();
    releaseLogin();
    await page.getByRole("button", { name: "목적지", exact: true }).waitFor();
    await profile();
    await selectPreference(page, "좌회전 부담", "매우 높음");
    await page
      .getByRole("button", { name: "내 성향 저장", exact: true })
      .click();
    await page.getByRole("heading", { name: "내 정보", exact: true }).waitFor();
    assert.equal(prefs.a.left_turn, 4);
    await logout();
    await login("b");
    await page.getByRole("button", { name: "목적지", exact: true }).waitFor();
    await profile();
    await page
      .getByRole("combobox", { name: "좌회전 부담", exact: true })
      .getByText("낮음", { exact: true })
      .waitFor();
    await page.screenshot({
      path: path.join(out, "preferences.png"),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .click();
    await logout();
    assert.equal(logouts, 2);
    invalid = true;
    await login("a");
    await page
      .getByRole("status")
      .filter({ hasText: "이메일 또는 비밀번호" })
      .waitFor();
    assert.equal(
      await page.getByLabel("비밀번호", { exact: true }).inputValue(),
      "",
    );
    assert.equal(await page.getByLabel("이메일", { exact: true }).inputValue(), "a@example.invalid");
    const stored = await page.evaluate(() =>
      [...Object.values(localStorage), ...Object.values(sessionStorage)].join(
        " ",
      ),
    );
    assert.ok(
      !stored.includes("test.a.token") && !stored.includes("synthetic-only"),
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: email UI/server verification, save, A/B isolation, local-scope logout, safe errors, password clearing, mobile overflow; provider calls mocked",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

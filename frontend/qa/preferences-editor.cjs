// Synthetic account transport only: no real account, provider, or backend calls.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  let releaseFirst;
  const firstResponse = new Promise((resolve) => (releaseFirst = resolve));
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => (markFirstStarted = resolve));
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const pageErrors = [];
    const numericWarnings = [];
    const unexpectedRequests = [];
    const saved = [];
    let preferences = {
      left_turn: 2,
      uturn: 3,
      congestion: 2,
      max_extra_minutes: 10,
      max_extra_minutes_per_100km: 10,
    };
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (
        /NaN|controlled.*uncontrolled|uncontrolled.*controlled/i.test(
          message.text(),
        )
      )
        numericWarnings.push(message.text());
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        url.hostname === "cdn.jsdelivr.net" &&
        request.resourceType() === "stylesheet"
      )
        return route.fulfill({ contentType: "text/css", body: "" });
      if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
        unexpectedRequests.push(url.hostname);
        return route.abort();
      }
      if (url.pathname === "/api/v1/preview-status")
        return route.fulfill({ json: { member_navigation: false } });
      if (url.pathname === "/api/v1/preferences") {
        if (request.method() === "PUT") {
          saved.push(request.postDataJSON());
          if (saved.length === 1) {
            markFirstStarted();
            await firstResponse;
            return route.fulfill({ status: 503, json: {} });
          }
          preferences = request.postDataJSON();
        }
        return route.fulfill({ json: preferences });
      }
      if (url.pathname.startsWith("/api/")) {
        unexpectedRequests.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(
      (process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173") +
        "/qa/auth-fixture.html",
    );
    await page.getByRole("button", { name: "QA 계정 A", exact: true }).click();
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await page.getByRole("button", { name: "내 정보", exact: true }).click();
    await page
      .getByRole("button", { name: "내 운전 성향", exact: true })
      .click();
    const minutes = page.getByLabel("100km당 추가 허용 시간(분)", {
      exact: true,
    });
    const save = page.getByRole("button", {
      name: "내 성향 저장",
      exact: true,
    });
    const form = minutes.locator("xpath=ancestor::form");
    const leftTurn = page.getByRole("combobox", {
      name: "좌회전 부담",
      exact: true,
    });
    const rightTurn = page.getByRole("combobox", {
      name: "우회전 부담",
      exact: true,
    });
    const menu = page.getByRole("listbox");

    await leftTurn.press("Enter");
    assert.equal(await leftTurn.getAttribute("aria-expanded"), "true");
    assert.equal(
      await menu
        .getByRole("option", { name: "보통", exact: true })
        .getAttribute("aria-selected"),
      "true",
    );
    await leftTurn.press("End");
    const highest = menu.getByRole("option", {
      name: "매우 높음",
      exact: true,
    });
    assert.equal(
      await leftTurn.getAttribute("aria-activedescendant"),
      await highest.getAttribute("id"),
    );
    await leftTurn.press("Escape");
    assert.equal(await menu.count(), 0);
    assert.equal(
      await leftTurn.getByText("보통", { exact: true }).isVisible(),
      true,
    );
    assert.equal(
      await leftTurn.evaluate((element) => document.activeElement === element),
      true,
    );

    await rightTurn.click();
    assert.equal(
      await menu
        .getByRole("option", { name: "따로 정하지 않음", exact: true })
        .getAttribute("aria-selected"),
      "true",
    );
    await leftTurn.click();
    assert.equal(await menu.count(), 1, "only the current menu stays open");
    assert.equal(await rightTurn.getAttribute("aria-expanded"), "false");
    await minutes.click();
    assert.equal(await menu.count(), 0, "clicking outside closes the menu");

    for (const invalid of ["", "-1", "31", "1.5"]) {
      await minutes.fill(invalid);
      assert.equal(await minutes.inputValue(), invalid);
      assert.equal(await minutes.getAttribute("aria-invalid"), "true");
      assert.equal(await save.isDisabled(), true);
      const described = await minutes.evaluate((element) =>
        element
          .getAttribute("aria-describedby")
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent),
      );
      assert(described.some((text) => text?.includes("정수")));
      await form.dispatchEvent("submit");
      assert.equal(saved.length, 0, "invalid form must not save");
    }
    await minutes.fill("0");
    assert.equal(await minutes.getAttribute("aria-invalid"), "false");
    assert.equal(await save.isEnabled(), true);
    assert.deepEqual(
      numericWarnings,
      [],
      "clearing the input must not render NaN",
    );

    await save.click();
    await Promise.race([
      firstStarted,
      new Promise((_, reject) => {
        setTimeout(
          () =>
            reject(
              new Error(
                "Preference save did not reach the synthetic transport",
              ),
            ),
          10000,
        ).unref();
      }),
    ]);
    const saving = page.getByRole("button", { name: "저장 중…", exact: true });
    assert.equal(await saving.getAttribute("aria-busy"), "true");
    assert.equal(await form.getAttribute("aria-busy"), "true");
    assert.equal(await minutes.isDisabled(), true);
    assert.equal(await leftTurn.isDisabled(), true);
    assert.equal(
      await page
        .getByRole("button", { name: "이전 화면으로", exact: true })
        .isDisabled(),
      true,
    );
    await form.dispatchEvent("submit");
    await form.dispatchEvent("submit");
    assert.equal(saved.length, 1, "pending save must not be duplicated");
    releaseFirst();
    await page
      .getByRole("alert")
      .filter({ hasText: "성향을 저장하지 못했어요" })
      .waitFor();
    assert.equal(
      await minutes.inputValue(),
      "0",
      "failed save preserves the draft",
    );
    assert.equal(await save.isEnabled(), true);
    assert.equal(await form.getAttribute("aria-busy"), "false");

    await minutes.fill("30");
    await leftTurn.press("ArrowDown");
    await leftTurn.press("End");
    await leftTurn.press("Enter");
    assert.equal(await menu.count(), 0);
    assert.equal(
      await leftTurn.getByText("매우 높음", { exact: true }).isVisible(),
      true,
    );
    await save.click();
    await minutes.waitFor({ state: "hidden" });
    assert.equal(saved.length, 2);
    assert.equal(saved[0].max_extra_minutes_per_100km, 0);
    assert.equal(saved[1].max_extra_minutes_per_100km, 30);
    assert.equal(saved[1].max_extra_minutes, 10);
    assert.equal(saved[1].left_turn, 4);
    assert.deepEqual(unexpectedRequests, []);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(numericWarnings, []);
    console.log(
      "PASS: dropdown keyboard selection/dismissal, validation, pending save lock, and failure/retry using synthetic transport",
    );
  } finally {
    releaseFirst();
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

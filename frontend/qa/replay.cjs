// Real browser + real local backend; no mocked API responses or provider calls.
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { assertCandidates, assertRightTurnChoices, assertZeroAllowance } = require("./candidate-contract.cjs");
const { normalCompare } = require("./normal-flow.cjs");

(async () => {
  const output = path.resolve(__dirname, "../../data/private/replay_ui");
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1200 },
    reducedMotion: "reduce",
  });
  let mapRequestsBlocked = 0;
  const providerAttempts = [],
    pageErrors = [],
    consoleErrors = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url()),
      host = url.hostname;
    if (
      host === "apis-navi.kakaomobility.com" ||
      (host === "dapi.kakao.com" && url.pathname.startsWith("/v2/local/"))
    ) {
      providerAttempts.push(host);
      return route.abort();
    }
    if (host.includes("kakao") || host.includes("daum")) {
      mapRequestsBlocked++;
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  const results = [];
  async function controls() {
    assert.equal(
      await page.getByLabel("시연 표본", { exact: true }).count(),
      0,
    );
  }
  async function compare(pair, extra = 10, prefs = {}) {
    const { res: response, body } = await normalCompare(
      page,
      pair,
      extra,
      prefs,
    );
    if (response.ok()) {
      assertCandidates(body);
      await page
        .getByRole("radio")
        .nth(body.routes.length - 1)
        .waitFor();
      assert.equal(await page.getByRole("radio").count(), body.routes.length);
      assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
      assert.equal(body.mode, "REPLAY");
      assert.equal(body.collection.live_api_calls, 0);
      assert.equal(
        await page.locator("[data-route-id]").count(),
        0,
        "fake design route lines must be hidden",
      );
      assert(
        !(await page.getByRole("radio").first().innerText()).includes(
          "부담점수",
        ),
      );
      assert(
        (await page.getByRole("radio").first().innerText()).includes("우회전"),
      );
    } else {
      await page
        .getByText("경로를 비교하지 못했어요", { exact: true })
        .waitFor();
      assert.equal(await page.getByRole("radio").count(), 0);
    }
    results.push({
      pair,
      extra,
      status: response.status(),
      count: body.routes?.length ?? 0,
      fastest_sec: body.routes?.find((route) => route.id === body.fastest_route_id)?.duration_sec ?? null,
    });
    return body;
  }
  try {
    await page.goto(process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173");
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    const normal = await compare("S01");
    await page.screenshot({
      path: path.join(output, "s01-default.png"),
      fullPage: true,
    });
    const zero = await compare("S01", 0);
    assertZeroAllowance(normal, zero);
    await page.screenshot({
      path: path.join(output, "s01-zero.png"),
      fullPage: true,
    });
    await compare("M07");
    await compare("M09");
    await page.screenshot({
      path: path.join(output, "m09-candidates.png"),
      fullPage: true,
    });
    await compare("XL06");
    assert.equal((await compare("S07")).routes.length, 1);
    await page.screenshot({
      path: path.join(output, "s07-single.png"),
      fullPage: true,
    });
    const failure = await compare("ML03");
    assert(failure.detail.includes("REPLAY ML03"));
    await page.screenshot({
      path: path.join(output, "ml03-provider-error.png"),
      fullPage: true,
    });
    // Existing manual place-search flow, using saved Local data over the proxy.
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .click();
    for (const [field, query] of [
      ["출발지", "대전역"],
      ["목적지", "세종시청"],
    ]) {
      await page.getByRole("button", { name: field, exact: true }).click();
      await page.getByRole("textbox").fill(query);
      await page.getByRole("button", { name: "검색", exact: true }).click();
      await page
        .getByRole("list", { name: "검색 결과" })
        .getByRole("button")
        .filter({ hasText: query })
        .click();
    }
    const manualResponse = page.waitForResponse((r) =>
      r.url().endsWith("/api/v1/routes/analyze"),
    );
    await page.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
    const manual = await (await manualResponse).json();
    assertCandidates(manual);
    assert.equal(manual.collection.replay_sample_id, "M07");
    await page.getByRole("radio").nth(manual.routes.length - 1).waitFor();
    await controls();
    assert.equal(
      await page.getByLabel("시연 표본", { exact: true }).count(),
      0,
    );
    // A real preference-profile change, distinct from extra-time filtering.
    await compare("ML12", 10, {
      "좌회전 부담": 2,
      "유턴 부담": 3,
      "혼잡 부담": 2,
      "우회전 부담": "",
      "복잡 안내 부담": "",
    });
    const right = await compare("ML12", 10, {
      "좌회전 부담": 0,
      "유턴 부담": 0,
      "혼잡 부담": 0,
      "우회전 부담": 4,
      "복잡 안내 부담": 0,
    });
    assertRightTurnChoices(right);
    await page.screenshot({
      path: path.join(output, "ml12-preference.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await compare("S01", 10, {
      "좌회전 부담": 2,
      "유턴 부담": 3,
      "혼잡 부담": 2,
      "우회전 부담": "",
      "복잡 안내 부담": "",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: path.join(output, "mobile-replay.png"),
      fullPage: true,
    });
    assert.equal(pageErrors.length, 0);
    assert.equal(providerAttempts.length, 0);
    const unexpectedConsole = consoleErrors.filter(
      (text) =>
        !text.includes("502 (Bad Gateway)") &&
        !text.includes("net::ERR_FAILED"),
    );
    assert.deepEqual(unexpectedConsole, []);
    assert(
      consoleErrors.filter((text) => text.includes("net::ERR_FAILED")).length <=
        mapRequestsBlocked,
    );
    const summary = {
      results,
      manual_place_search: "PASS",
      preference_recalculation: "PASS",
      mobile_overflow: false,
      pageErrors,
      expected_http_502_count: consoleErrors.filter((text) =>
        text.includes("502 (Bad Gateway)"),
      ).length,
      map_requests_blocked: mapRequestsBlocked,
      provider_request_attempts: providerAttempts.length,
    };
    await fs.writeFile(
      path.join(output, "browser-qa.json"),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary));
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

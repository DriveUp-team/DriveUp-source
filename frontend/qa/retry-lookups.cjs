// Run against an HTTP-mode web build with VITE_DRIVEUP_REPLAY=true.
// The local transport holds responses so cancellation and rapid retries are deterministic.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const root = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const browser = await chromium.launch({
    headless: true,
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === new URL(root).origin
        ? route.continue()
        : route.abort(),
    );
    await page.addInitScript(() => {
      const upstream = window.fetch.bind(window);
      const requests = (window.__retryLookups = {
        preferences: [],
        samples: [],
      });
      window.fetch = (input, init) => {
        const path = new URL(
          input instanceof Request ? input.url : input,
          location.href,
        ).pathname;
        const kind =
          path === "/api/v1/preferences"
            ? "preferences"
            : path === "/api/v1/replay/samples"
              ? "samples"
              : null;
        if (!kind) return upstream(input, init);
        return new Promise((resolve) =>
          requests[kind].push({
            signal: init?.signal,
            reply(status, body) {
              resolve(new Response(JSON.stringify(body), { status }));
            },
          }),
        );
      };
    });
    const untilCount = (kind, count) =>
      page.waitForFunction(
        ([kind, count]) => window.__retryLookups[kind].length === count,
        [kind, count],
        { timeout: 5000 },
      );
    const reply = (kind, index, status, body) =>
      page.evaluate(
        ([kind, index, status, body]) =>
          window.__retryLookups[kind][index].reply(status, body),
        [kind, index, status, body],
      );
    const aborted = (kind, index) =>
      page.evaluate(
        ([kind, index]) => window.__retryLookups[kind][index].signal.aborted,
        [kind, index],
      );
    const retry = page.getByRole("button", { name: "다시 시도", exact: true });
    const pressTwice = (locator) =>
      locator.evaluate((button) => {
        button.click();
        button.click();
      });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const pref = (left_turn) => ({
      left_turn,
      uturn: 2,
      congestion: 2,
      max_extra_minutes: 10,
    });
    const samples = (name) => ({
      mode: "REPLAY",
      items: [
        {
          origin: {
            id: "o",
            name,
            address: "예시",
            latitude: 37,
            longitude: 127,
          },
          destination: {
            id: "d",
            name: "가상 도착",
            address: "예시",
            latitude: 37.1,
            longitude: 127.1,
          },
        },
      ],
    });

    await page.goto(root);
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await button("내 정보").click();
    await button("내 운전 성향").click();
    await untilCount("preferences", 1);
    await page
      .getByRole("status")
      .filter({ hasText: "운전 성향을 불러오는 중" })
      .waitFor();
    await reply("preferences", 0, 503, {});
    await page
      .getByRole("alert")
      .filter({ hasText: "운전 성향을 불러오지 못했어요" })
      .waitFor();
    await pressTwice(retry);
    await untilCount("preferences", 2);
    await page
      .getByRole("status")
      .filter({ hasText: "운전 성향을 불러오는 중" })
      .waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-native-resume")),
    );
    await untilCount("preferences", 3);
    assert.equal(await aborted("preferences", 1), true);
    await reply("preferences", 2, 200, pref(3));
    const left = page.getByRole("combobox", {
      name: "좌회전 부담",
      exact: true,
    });
    await left.waitFor();
    await reply("preferences", 1, 200, pref(1));
    await left.getByText("높음", { exact: true }).waitFor();
    await button("이전 화면으로").click();
    await button("홈").click();

    await button("출발지").click();
    await untilCount("samples", 1);
    const search = page.getByRole("textbox");
    await search.fill("둘째");
    await reply("samples", 0, 503, {});
    await retry.waitFor();
    await pressTwice(retry);
    await untilCount("samples", 2);
    await page
      .getByRole("status")
      .filter({ hasText: "저장된 장소 목록을 불러오는 중" })
      .waitFor();
    await reply("samples", 1, 200, samples("둘째 출발지"));
    assert.equal(await search.inputValue(), "둘째");
    await page.locator('[data-place-name="둘째 출발지"]').click();
    await button("목적지").click();
    await untilCount("samples", 3);
    await button("이전 화면으로").click();
    await button("출발지").click();
    await untilCount("samples", 4);
    assert.equal(await aborted("samples", 2), true);
    await search.fill("출발지");
    await reply("samples", 3, 200, samples("새 출발지"));
    await page.locator('[data-place-name="새 출발지"]').waitFor();
    await reply("samples", 2, 200, samples("이전 출발지"));
    assert.deepEqual(
      await page
        .locator("[data-place-name]")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.placeName)),
      ["새 출발지"],
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: replay samples retry and filtering; preference loading/error/retry; duplicate click deduplication, canceled requests and late responses",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

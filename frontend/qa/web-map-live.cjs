// Actual local app + official SDK, no SDK/response stubbing. Never calls Local/Directions.
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { assertCandidates, assertRightTurnChoices, assertZeroAllowance } = require("./candidate-contract.cjs");
(async () => {
  const output = path.resolve(__dirname, "../../data/private/replay_ui");
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const counts = { sdk: 0, map_resources: 0, provider_blocked: 0 };
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.hostname === "apis-navi.kakaomobility.com" ||
        (url.hostname === "dapi.kakao.com" &&
          url.pathname.startsWith("/v2/local/"))
      ) {
        counts.provider_blocked++;
        return route.abort();
      }
      if (
        url.hostname === "dapi.kakao.com" &&
        url.pathname === "/v2/maps/sdk.js"
      )
        counts.sdk++;
      else if (/kakao|daumcdn|daum\.net/.test(url.hostname))
        counts.map_resources++;
      return route.continue();
    });
    const page = await context.newPage();
    const sdkResponses = [];
    const sdkFailures = [];
    page.on("requestfailed", (request) => {
      const url = new URL(request.url());
      if (
        url.hostname === "dapi.kakao.com" &&
        url.pathname === "/v2/maps/sdk.js"
      )
        sdkFailures.push(request.failure()?.errorText ?? "unknown");
    });
    page.on("response", async (response) => {
      const url = new URL(response.url());
      if (
        url.hostname !== "dapi.kakao.com" ||
        url.pathname !== "/v2/maps/sdk.js"
      )
        return;
      const entry = { status: response.status() };
      sdkResponses.push(entry);
      if (response.status() >= 400) {
        const body = await response.json().catch(() => null);
        if (typeof body?.message === "string")
          entry.message = body.message.replace(
            /[A-Za-z0-9_-]{24,}/g,
            "[redacted]",
          );
      }
    });
    // Never print console messages or failed request URLs: SDK URLs contain the client key.
    let pageErrorCount = 0,
      consoleErrorCount = 0,
      expected502 = 0;
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      if (message.text().includes("502 (Bad Gateway)")) expected502++;
      else consoleErrorCount++;
    });
    page.on("pageerror", () => pageErrorCount++);
    await page.goto("http://127.0.0.1:5173/");
    await page
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    await page
      .getByRole("button", { name: "저장 응답으로 비교", exact: true })
      .click();
    await page.getByRole("radio").nth(1).waitFor();
    const map = page.locator('[aria-label="카카오 도로 지도"]:visible').first();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("[data-map-state]")].some(
          (el) =>
            el.getClientRects().length &&
            ["error", "tiles-loaded"].includes(el.dataset.mapState),
        ),
      null,
      { timeout: 35000 },
    );
    const state = await map.getAttribute("data-map-state");
    await page.screenshot({
      path: path.join(output, "web-map-live-desktop.png"),
      fullPage: true,
    });
    const summary = {
      official_sdk_not_stubbed: true,
      map_state: state,
      real_tiles_verified: state === "tiles-loaded",
      counts,
      sdkResponses,
      sdkFailures,
      pageErrorCount,
    };
    if (state !== "tiles-loaded") {
      await fs.writeFile(
        path.join(output, "web-map-live.json"),
        JSON.stringify(
          {
            ...summary,
            status: "BLOCKED: configure JavaScript key/domain/map service",
          },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ ...summary, status: "BLOCKED" }));
      process.exitCode = 2;
      return;
    }
    async function compare(id, extra = 10, prefs = {}) {
      if (!(await page.locator("details[open]").count()))
        await page.getByText("표본·운전 성향 선택", { exact: true }).click();
      await page.getByLabel("시연 표본", { exact: true }).selectOption(id);
      await page
        .getByLabel("추가 허용시간(분)", { exact: true })
        .fill(String(extra));
      for (const [label, value] of Object.entries(prefs))
        await page
          .getByLabel(label, { exact: true })
          .selectOption(String(value));
      const response = page.waitForResponse((r) =>
        r.url().endsWith("/api/v1/routes/analyze"),
      );
      await page
        .getByRole("button", { name: "저장 응답으로 비교", exact: true })
        .click();
      const res = await response,
        body = await res.json();
      if (res.ok()) {
        assertCandidates(body);
        await page.getByRole("radio").last().waitFor();
        assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
      }
      else await page.getByText(/REPLAY ML03/).waitFor();
      console.log(
        JSON.stringify({
          stage: "compare",
          id,
          paths: await page
            .locator('[aria-label="지도 SDK 영역"] svg path')
            .count(),
        }),
      );
      await page.waitForFunction(
        (n) =>
          document.querySelectorAll('[aria-label="지도 SDK 영역"] svg path')
            .length === n,
        (body.routes?.length ?? 0) * 2,
      );
      return body;
    }
    async function lastLinePoint(color) {
      const handle = await page.waitForFunction(
        (color) => {
          const paths = [
            ...document.querySelectorAll(
              '[aria-label="지도 SDK 영역"] svg path',
            ),
          ];
          const line = paths.find((p) => getComputedStyle(p).stroke === color);
          if (!line) return null;
          const length = line.getTotalLength(),
            matrix = line.getScreenCTM();
          for (let fraction = 0.01; fraction < 0.99; fraction += 0.005) {
            const p = line.getPointAtLength(length * fraction),
              transformed = new DOMPoint(p.x, p.y).matrixTransform(matrix);
            if (
              document.elementFromPoint(transformed.x, transformed.y) === line
            )
              return { x: transformed.x, y: transformed.y };
          }
          return null;
        },
        color,
        { timeout: 10000 },
      );
      return handle.jsonValue();
    }
    const samples = [];
    for (const [id, sourceCount] of [
      ["S01", 2],
      ["M07", 3],
      ["M09", 3],
      ["XL06", 2],
      ["ML12", 2],
      ["S07", 1],
      ["ML03", 0],
    ]) {
      const body = await compare(id);
      const count = body.routes?.length ?? 0;
      assert.ok(sourceCount ? count >= 1 && count <= sourceCount : count === 0);
      assert.equal(await page.locator("[data-map-route-id]").count(), count);
      let actualLineClicked = false;
      if (count) {
        await page.getByRole("radio").first().click();
        await page
          .locator('[data-map-route-id][aria-pressed="true"]')
          .waitFor();
        const lastId = body.routes.at(-1).id;
        const color =
          lastId === body.routes[0].id
            ? "rgb(36, 85, 175)"
            : lastId === body.fastest_route_id
              ? "rgb(86, 103, 120)"
              : ["rgb(142, 157, 170)", "rgb(133, 152, 189)", "rgb(103, 127, 165)"][(count - 1) % 3];
        const point = await lastLinePoint(color);

        console.log(JSON.stringify({ stage: "line-click", id }));
        if (point) {
          await page.mouse.click(point.x, point.y);
          actualLineClicked = true;
        } else
          await page
            .locator(`[data-map-route-id="${body.routes.at(-1).id}"]`)
            .click();
        await page.waitForFunction(
          (id) =>
            document
              .querySelector('[data-map-route-id][aria-pressed="true"]')
              ?.getAttribute("data-map-route-id") === id,
          body.routes.at(-1).id,
        );
        assert.equal(
          await page.getByRole("radio").last().getAttribute("aria-checked"),
          "true",
        );
      }
      await page.screenshot({
        path: path.join(output, `web-map-live-${id}.png`),
        fullPage: true,
      });
      samples.push({ id, count, actual_line_click: actualLineClicked });
    }
    const normal = await compare("S01"),
      zero = await compare("S01", 0);
    assertZeroAllowance(normal, zero);
    await compare("ML12");
    const right = await compare("ML12", 10, {
      "좌회전 부담": 0,
      "유턴 부담": 0,
      "혼잡 부담": 0,
      "우회전 부담": 4,
      "복잡 안내 부담": 0,
    });
    assertRightTurnChoices(right);
    await page.getByRole("button", { name: "확대", exact: true }).click();
    await page.getByRole("button", { name: "축소", exact: true }).click();
    await page
      .getByRole("button", { name: "경로 전체 보기", exact: true })
      .click();
    // Real pointer drag on the official map surface, then restore all routes.
    const area = await map.boundingBox();
    await page.mouse.move(
      area.x + area.width * 0.6,
      area.y + area.height * 0.65,
    );
    await page.mouse.down();
    await page.mouse.move(
      area.x + area.width * 0.7,
      area.y + area.height * 0.7,
      { steps: 12 },
    );
    await page.mouse.up();
    await page
      .getByRole("button", { name: "경로 전체 보기", exact: true })
      .click();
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
    await page
      .getByRole("button", { name: "경로 전체 보기", exact: true })
      .click();
    const touchPoint = await lastLinePoint("rgb(66, 119, 219)");
    assert(touchPoint);
    await page.touchscreen.tap(touchPoint.x, touchPoint.y);
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll('[role="radio"]')[1]
          ?.getAttribute("aria-checked") === "true",
    );
    summary.mobile_touch_selection = true;
    await page.screenshot({
      path: path.join(output, "web-map-live-mobile.png"),
      fullPage: true,
    });
    assert.equal(counts.provider_blocked, 0);
    assert.equal(pageErrorCount, 0);
    assert.equal(consoleErrorCount, 0);
    summary.console_errors = consoleErrorCount;
    summary.expected_http_502_count = expected502;
    summary.samples = samples;
    summary.actual_line_card_sync = true;
    summary.preference_recalculation = true;
    summary.mobile_resize = true;
    summary.pointer_drag = true;
    await fs.writeFile(
      path.join(output, "web-map-live.json"),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary));
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(
    "Live map verification failed: " +
      String(error.message)
        .replace(/https?:\/\/[^\s]+/g, "[url]")
        .replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]"),
  );
  process.exitCode = 1;
});

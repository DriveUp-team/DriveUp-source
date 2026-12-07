// Route geometry and SDK/bridge doubles. No real map, directions or GPS calls.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

const sdk = `(() => {
  const lines = window.trafficTestLines = [];
  window.trafficFitCount = 0;
  class LatLng { constructor(latitude, longitude) { Object.assign(this, {latitude, longitude}); } }
  class LatLngBounds { extend() {} isEmpty() { return false; } }
  class Map {
    constructor(container) { this.container = container; }
    relayout() {}
    setCenter(position) { this.center = position; window.trafficMapCenter = position; }
    setLevel(level) { this.level = level; window.trafficMapLevel = level; }
    setBounds(bounds, top, right, bottom) { window.trafficFitCount++; window.trafficMapPadding = {top, bottom}; }
  }
  class Overlay { constructor(options) { Object.assign(this, options); } setMap(map) { this.map = map; } }
  class CustomOverlay extends Overlay {
    constructor(options) { super(options); this.setMap(options.map); }
    setMap(map) {
      super.setMap(map);
      if (map) {
        this.content.dataset.overlayOrder = this.zIndex;
        map.container.append(this.content);
      } else this.content.remove();
    }
  }
  class Polyline extends Overlay { constructor(options) { super(options); lines.push(this); } }
  const event = {
    addListener(_, name, fn) { if (name === "tilesloaded") queueMicrotask(fn); },
    removeListener() {},
  };
  window.kakao = { maps: { load: (fn) => fn(), LatLng, LatLngBounds, Map, Polyline, Marker: Overlay, CustomOverlay, event } };
})();`;

const first = Array.from({ length: 7 }, (_, i) => ({
  latitude: 37 + i / 1000,
  longitude: 127,
}));
const second = first.map((point, i) => ({
  ...point,
  longitude: i > 0 && i < 6 ? 127.001 : point.longitude,
}));
const third = first.map((point, i) => ({
  ...point,
  longitude: i > 0 && i < 6 ? 127.002 : point.longitude,
}));
const firstTraffic = [
  { start_index: 0, end_index: 1, level: "clear" },
  { start_index: 2, end_index: 4, level: "slow" },
  { start_index: 4, end_index: 5, level: "heavy" },
];
const secondTraffic = [{ start_index: 1, end_index: 5, level: "heavy" }];
const preferences = {
  left_turn: 2,
  uturn: 2,
  congestion: 2,
  max_extra_minutes: 10,
  max_extra_minutes_per_100km: 30,
};
const places = [
  { id: "p1", name: "서울시청", address: "QA", ...first[0] },
  { id: "p6", name: "강남역", address: "QA", ...first.at(-1) },
];
const comparison = {
  status: "OK",
  search_id: "traffic-test",
  fastest_route_id: "first",
  recommended_route_id: "second",
  allowed_extra_sec: 205,
  used_traffic: true,
  routes: [
    ["first", first, firstTraffic],
    ["second", second, secondTraffic],
    [
      "invalid",
      third,
      [{ start_index: 0, end_index: third.length, level: "heavy" }],
    ],
  ].map(([id, geometry, traffic_segments], i) => ({
    id,
    geometry,
    traffic_segments,
    incidents: i === 2 ? undefined : {
      status: "available",
      source: i === 0 ? "gyeonggi" : undefined,
      items: i === 0 ? [{ kind: "construction", ...first[2], road: "테스트로",
        distance_m: 230, restriction: "부분 통제" }] : [],
    },
    incident_history: {
      source: "its", checked_at: i === 2 ? "invalid" : "2026-11-29T19:25:00Z",
      items: [{ kind: "accident", ...geometry[3], road: "기록 도로",
        distance_m: 1500, restriction: "접수 당시 부분 통제" }],
    },
    duration_sec: [1769, 1939, 2039][i],
    distance_m: [11400, 12700, 12300][i],
    left_turns: [5, 2, 3][i],
    right_turns: [4, 6, 5][i],
    complex_maneuvers: [8, 6, 5][i],
    toll_krw: [1200, 1000, 0][i],
    within_time_budget: i !== 2,
    uturns: [1, 0, 1][i],
    congestion: null,
    road_mix: [
      { expressway_pct: 20, national_pct: 40, other_pct: 35, unknown_pct: 5 },
      { expressway_pct: 62.5, national_pct: 12.5, other_pct: 25, unknown_pct: 0 },
      { expressway_pct: 130, national_pct: 0, other_pct: 0, unknown_pct: 0 },
    ][i],
    accident_hotspots: [
      { year: 2024, items: [] },
      { year: 2024, items: [{
        id: "qa-area", name: "시험 교차로 부근", kind: "보행노인",
        accident_count: 5, distance_m: 1200, ...second[3],
      }] },
      undefined,
    ][i],
  })),
};

const legendName = "선택 경로의 교통 상태";
const color = {
  clear: "#16833D",
  slow: "#E4AC14",
  heavy: "#D43A38",
  unknown: "#68778A",
  series: ["#8446B5", "#1765BE", "#A4521C"],
};

async function mobileComparison(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const output = process.env.DRIVEUP_COMPARE_SCREENSHOTS;
  if (output) await fs.mkdir(output, { recursive: true });
  const capture = async (page, name) => {
    if (output)
      await page.screenshot({
        path: path.join(output, name + ".png"),
        animations: "disabled",
      });
  };
  let response = comparison;
  await context.route("**/*", (request) => {
    const url = new URL(request.request().url());
    if (url.host === "dapi.kakao.com")
      return request.fulfill({
        contentType: "application/javascript",
        body: sdk,
      });
    if (url.origin !== base) return request.abort();
    if (url.pathname === "/api/v1/preferences")
      return request.fulfill({ json: preferences });
    if (url.pathname === "/api/v1/places")
      return request.fulfill({
        json: {
          mode: "MOCK",
          items: places.filter((p) =>
            p.name.includes(url.searchParams.get("q")),
          ),
        },
      });
    if (url.pathname === "/api/v1/routes/analyze") {
      if (response === null)
        return request.fulfill({
          status: 503,
          json: { detail: "synthetic failure" },
        });
      return request.fulfill({ json: { ...response, mode: "MOCK" } });
    }
    return request.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(base);
    const fontFile = process.env.DRIVEUP_COMPARE_FONT;
    if (fontFile) {
      const font = (await fs.readFile(fontFile)).toString("base64");
      await page.addStyleTag({
        content: `@font-face{font-family:"Pretendard Variable";src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:45 920;}`,
      });
      await page.evaluate(() =>
        document.fonts.load("500 16px Pretendard Variable"),
      );
    }
    await choosePlaces(page);
    await button(page, "내 정보").click();
    await button(page, "출처").click();
    await page.getByRole("heading", { name: "출처", exact: true }).waitFor();
    assert(await page.getByText(/한국도로교통공단 2024년 자료/).isVisible());
    assert.equal(await page.getByRole("link", { name: "사고 다발 구간 원문 보기" }).getAttribute("href"), "https://www.data.go.kr/data/15029185/standard.do");
    await capture(page, "00-sources");
    await button(page, "이전 화면으로").click();
    await button(page, "홈").click();
    await compare(page);
    const cards = page.locator(".compare-card");
    const grip = button(page, "경로 비교 패널");
    const confirm = button(page, "선택한 경로 확인");
    const graph = page.getByRole("region", { name: "경로별 비교 그래프" });
    assert.equal(await cards.count(), 3);
    assert.deepEqual(await cards.locator(".compare-card-label").allTextContents(), ["후보 A", "후보 B", "후보 C"]);
    assert.deepEqual(await cards.locator(".compare-card-toll").allTextContents(), ["통행료 1,200원", "통행료 1,000원", "통행료 0원"]);
    assert(await page.getByRole("radio", {name: /후보 C.*통행료 0원/}).isVisible());
    assert(await cards.locator(".compare-card-toll").evaluateAll((rows) =>
      rows.every((row) => row.scrollWidth <= row.clientWidth)));
    assert.equal(await cards.locator(".compare-card-overage").count(), 1);
    const timePositions = await cards.locator(".compare-card-delta").evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().top),
    );
    assert(Math.max(...timePositions) - Math.min(...timePositions) < 1);
    assert(await cards.nth(2).getByText("허용시간 1분 5초 초과").isVisible());
    assert.equal(await page.locator("[data-route-id] circle, [data-route-id] text").count(), 0);
    assert.equal(await grip.locator("span").evaluate((el) => el.offsetHeight), 3);
    assert(await confirm.isDisabled());
    assert(!(await graph.isVisible()));
    const collapsedMap = await page.locator(".screen-compare > main").boundingBox();
    assert(Math.abs(collapsedMap.height - 844 * 0.61) < 2);
    const confirmBounds = await confirm.boundingBox();
    assert(confirmBounds.y + confirmBounds.height <= 844);
    async function verifyHint(width) {
      const { gap, verticalOffset, right } = await page.locator(".compare-grip-area").evaluate((area) => {
        const hint = area.querySelector(".compare-graph-hint").getBoundingClientRect();
        const handle = area.querySelector(".compare-grip span").getBoundingClientRect();
        return { gap: hint.left - handle.right,
          verticalOffset: hint.top + hint.height / 2 - (handle.top + handle.height / 2),
          right: hint.right };
      });
      assert(gap >= 6 && gap <= 12, "the hint must sit next to the handle");
      assert(Math.abs(verticalOffset) < 2);
      assert(right <= width - 6);
    }
    await verifyHint(390);
    await capture(page, "01-collapsed");
    await page.setViewportSize({ width: 320, height: 700 });
    await verifyHint(320);
    await capture(page, "01a-narrow-hint");
    await page.setViewportSize({ width: 390, height: 844 });
    const compareAll = page.getByRole("checkbox", { name: "전체 비교해보기" });
    const { titleBounds, tripBounds, backBounds } = await page
      .locator(".compare-header")
      .evaluate((header) => {
        const [title, trip, back] = ["h1", ".compare-trip", "button"].map(
          (selector) => header.querySelector(selector).getBoundingClientRect().toJSON(),
        );
        return { titleBounds: title, tripBounds: trip, backBounds: back };
      });
    assert(
      tripBounds.x > titleBounds.x &&
        Math.abs(
          tripBounds.y + tripBounds.height - titleBounds.y - titleBounds.height,
        ) < 5,
    );
    const backOffset = backBounds.y + backBounds.height / 2 - titleBounds.y - titleBounds.height / 2;
    assert(Math.abs(backOffset) < 4, `back button and title differ by ${backOffset}px`);
    const tapMapRoute = (id) => page.locator(`[data-route-id="${id}"] path`).first().dispatchEvent("click");
    await tapMapRoute("second");
    assert.equal(await page.locator('[data-marker="출발"] path').getAttribute("fill"), color.series[1]);
    assert(await page.getByRole("radio").nth(1).isChecked());
    assert.equal(await grip.getAttribute("aria-expanded"), "false");
    assert(!(await graph.isVisible()));
    await grip.click();
    await graph.waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector(".screen-compare > main");
      return Math.abs(el.getBoundingClientRect().height - (844 * 0.25 + 42)) < 2;
    });
    const expandedMap = await page.locator(".screen-compare > main").boundingBox();
    assert(Math.abs(expandedMap.height - (844 * 0.25 + 42)) < 2);
    assert.equal(await graph.locator(".compare-bar-row").count(), 4);
    assert.equal(
      await graph
        .locator(".compare-track")
        .first()
        .evaluate((el) => el.getBoundingClientRect().height),
      12,
    );
    assert(
      await graph.getByRole("listitem", { name: "B 경로 2회" }).isVisible(),
    );
    assert.equal(
      await graph
        .locator(".compare-track > span:not(.compare-metric)")
        .first()
        .evaluate((el) => getComputedStyle(el).animationName),
      "compare-fill",
    );
    await button(page, "도로·안전").click();
    const roads = page.getByRole("region", { name: "도로 비율", exact: true });
    const selectedRoads = roads.getByRole("region", { name: "후보 B 도로 비율" });
    assert(await selectedRoads.getByText("62.5%").isVisible());
    assert(await selectedRoads.getByText("12.5%").isVisible());
    assert.equal(await roads.getByRole("region").count(), 1);
    assert.equal(await page.getByText(/후보 [ABC]보다/).count(), 0);
    await capture(page, "02-road-mix");
    await compareAll.check();
    assert.equal(await roads.getByRole("region").count(), 3);
    assert(await roads.getByText("미확인", { exact: true }).isVisible());
    assert(await roads.getByText("도로 비율 정보 없음").isVisible());
    assert.equal(await roads.getByText(/%/).count(), 0);
    assert(await roads.getByRole("list", { name: "도로 종류" }).isVisible());
    await button(page, "회전·속도").click();
    assert.equal(await page.locator('[data-marker="출발"] path').getAttribute("fill"), "#FFD23F");
    assert.equal(await graph.locator(".compare-bar-row").count(), 12);
    assert.equal(
      await graph
        .locator(".compare-track")
        .first()
        .evaluate((el) => el.getBoundingClientRect().height),
      7,
    );
    await capture(page, "03-overview");
    await tapMapRoute("second");
    assert(!(await compareAll.isChecked()));
    assert(await confirm.isDisabled());
    assert.equal(await grip.getAttribute("aria-expanded"), "false");
    assert(!(await graph.isVisible()));
    await tapMapRoute("second");
    await compareAll.check();
    const settlePanel = () => page.locator(".screen-compare").evaluate(async (el) => {
      await new Promise(requestAnimationFrame);
      el.getBoundingClientRect();
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {})));
    });
    async function drag(delta) {
      await settlePanel();
      const box = await grip.boundingBox();
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + delta, { steps: 8 });
      await page.mouse.up();
      await settlePanel();
    }
    await drag(75);
    assert(!(await graph.isVisible()));
    await drag(-75);
    await graph.waitFor();
    assert.equal(await grip.getAttribute("aria-expanded"), "true");
    assert.equal(await graph.getByText("23.6", { exact: true }).count(), 1);
    assert(await compareAll.isChecked());
    await drag(-75);
    assert.equal(await page.locator(".route-compare").getAttribute("data-panel"), "full");
    const fullPanel = await page.locator(".route-compare").boundingBox();
    assert(fullPanel.y < 2 && fullPanel.height > 820);
    await drag(75);
    assert.equal(await page.locator(".route-compare").getAttribute("data-panel"), "expanded");
    await button(page, "비교 기준 보기").click();
    const dialog = page.getByRole("dialog", { name: "비교 기준" });
    assert(await dialog.getByText("최대 3분 25초").isVisible());
    assert(await dialog.getByText("경로를 고르는 기준").isVisible());
    assert(await dialog.getByText(/경로마다 예상 시간, 회전 횟수, 통행료/).isVisible());
    assert(await dialog.getByText(/전체 거리에서 고속도로와 일반국도/).isVisible());
    assert.equal(await dialog.getByRole("heading", { name: /추천/ }).count(), 0);
    await capture(page, "04-criteria");
    await page.mouse.click(12, 12);
    await dialog.waitFor({ state: "hidden" });
    assert(await page.getByRole("radio").nth(1).isChecked());
    assert.equal(await grip.getAttribute("aria-expanded"), "true");
    await drag(75);
    assert.equal(await grip.getAttribute("aria-expanded"), "false");
    for (const [width, height] of [
      [360, 600],
      [390, 844],
      [430, 900],
    ]) {
      await page.setViewportSize({ width, height });
      if (width === 360)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "24px";
        });
      await grip.click();
      await button(page, "비교 기준 보기").scrollIntoViewIfNeeded();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const bounds = await confirm.boundingBox();
      assert(bounds.y + bounds.height <= height);
      assert(bounds.height >= 52);
      await grip.click();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
    await drag(75);
    const options = page.getByRole("group", { name: "지도에서 볼 경로" });
    assert(await options.isVisible());
    const selectA = options.getByRole("button", { name: "A 경로" });
    const selectB = options.getByRole("button", { name: "B 경로" });
    await selectA.click();
    assert.equal(await selectA.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("[data-route-id]").count(), 1);
    const arrow = page.locator('[data-marker="출발"]');
    const flag = page.locator('[data-marker="도착"]');
    const cloth = flag.locator(".route-finish-cloth");
    const markerScale = (marker) => marker.evaluate((el) => el.getScreenCTM().a);
    assert(Math.abs((await markerScale(arrow)) - 4) < 0.02);
    assert(Math.abs((await markerScale(flag)) - 4) < 0.02);
    assert.equal(await flag.locator(":scope > g > path").count(), 1);
    assert.equal(await flag.locator('circle[cy="8"]').getAttribute("cy"), "8");
    assert.equal(await cloth.evaluate((el) => getComputedStyle(el).animationName), "route-flag-wave");
    const wave = await cloth.evaluate(async (el) => {
      const [animation] = el.getAnimations();
      await animation.ready;
      animation.pause();
      animation.currentTime = 0;
      const rest = getComputedStyle(el).transform;
      animation.currentTime = 450;
      const crest = getComputedStyle(el).transform;
      animation.play();
      return [rest, crest];
    });
    assert.notEqual(wave[0], wave[1]);
    const zoom = button(page, "확대");
    if (await zoom.isEnabled()) await zoom.click();
    assert(Math.abs((await markerScale(arrow)) - 4) < 0.02);
    assert(Math.abs((await markerScale(flag)) - 4) < 0.02);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await cloth.evaluate((el) => getComputedStyle(el).animationName), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const map = page.getByRole("img", { name: "디자인용 예시 지도" });
    const zoomedView = await map.getAttribute("viewBox");
    await selectB.click();
    assert.equal(await selectB.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("[data-route-id]").getAttribute("data-route-id"), "second");
    assert.equal(await map.getAttribute("viewBox"), zoomedView);
    await options.getByRole("button", { name: "전체" }).click();
    assert.equal(await page.locator("[data-route-id]").count(), 3);
    assert.equal(await map.getAttribute("viewBox"), zoomedView);
    assert(!(await confirm.isVisible()));
    await drag(-75);
    assert(!(await options.isVisible()));
    await page.setViewportSize({ width: 360, height: 600 });
    assert(await compareAll.isChecked());
    await grip.click();
    const comparisonScroll = page.locator(".compare-scroll");
    await button(page, "비교 기준 보기").scrollIntoViewIfNeeded();
    assert(await comparisonScroll.evaluate((el) => el.scrollTop > 0));
    await tapMapRoute("invalid");
    assert(await page.getByRole("radio").nth(2).isChecked());
    assert(!(await compareAll.isChecked()));
    assert.equal(await comparisonScroll.evaluate((el) => el.scrollTop), 0);
    assert.equal(await graph.locator(".compare-bar-row").count(), 4);
    assert(
      await graph
        .getByRole("listitem", { name: "C 경로 21.7km/h" })
        .isVisible(),
    );
    await confirm.click();
    await page
      .getByRole("heading", { name: "선택 경로 상세", exact: true })
      .waitFor();
    const summary = page.getByRole("region", { name: "선택 경로 요약" });
    assert(await summary.getByText("34분", { exact: true }).isVisible());
    assert(await summary.getByText("허용시간 1분 5초 초과", { exact: true }).isVisible());
    const detailToll = summary.locator("dt").filter({hasText: /^통행료$/}).locator("+ dd");
    assert.equal(await detailToll.innerText(), "0원");
    const longNameFits = await summary.evaluate((node) => {
      const destination = Array.from(node.querySelectorAll("dt")).find((item) => item.textContent === "도착").nextElementSibling;
      const previous = destination.textContent;
      destination.textContent = "서울특별시강남구매우긴상세목적지이름".repeat(4);
      const fits = destination.scrollWidth <= destination.clientWidth &&
        node.scrollWidth <= node.clientWidth;
      destination.textContent = previous;
      return fits;
    });
    assert(longNameFits, "Long place names should wrap within the detail card");
    assert.equal(await page.getByRole("columnheader", { name: "최단 시간 경로" }).count(), 0);
    await button(page, "이전 화면으로").click();

    async function rerun(value) {
      response = value;
      await supplyOrigin(page);
      if (await grip.isVisible()) await button(page, "이전 화면으로").click();
      await button(page, /나에게 맞는 길 찾기/).click();
    }
    const rankedIds = ["second", "invalid", "first"];
    await rerun({
      ...comparison,
      score_version: "driveup-preference-v1",
      recommended_route_id: null,
      routes: rankedIds.map((id, i) => ({
        ...comparison.routes.find((route) => route.id === id),
        burden_score: [12.5, 25, 75][i],
      })),
    });
    await cards.first().waitFor();
    assert.deepEqual(await cards.locator(".compare-card-input").evaluateAll(items => items.map(item => item.value)), rankedIds);
    assert.equal(await cards.locator(".compare-card-delta").count(), 0);
    assert.equal(await cards.getByText(/부담\s*\d|부담 정보 없음/).count(), 0);
    assert.equal(await page.getByText("내 설정 기준", { exact: true }).count(), 0);
    assert(await confirm.isDisabled());
    await button(page, "비교 기준 보기").click();
    assert(await dialog.getByText(/부담 점수가 낮은 순서로/).isVisible());
    await capture(page, "05-ranked-criteria");
    await button(page, "비교 기준 닫기").click();
    await cards.first().click();
    await confirm.click();
    assert.equal(await detailToll.innerText(), "1,000원");
    await button(page, "이전 화면으로").click();
    await rerun({
      ...comparison,
      routes: [comparison.routes[1]],
      fastest_route_id: "second",
      recommended_route_id: "second",
    });
    await cards.first().waitFor();
    assert.equal(await cards.count(), 1);
    assert(await confirm.isDisabled());
    assert(!(await cards.first().locator("input").isChecked()));
    assert(await cards.first().getByText("후보 A").isVisible());
    await grip.press("ArrowUp");
    assert(await graph.isVisible());
    assert(await confirm.isDisabled());
    await grip.press("ArrowDown");
    assert(
      (await page
        .getByText("현재 비교할 수 있는 대안 경로가 없어요")
        .count()) === 1,
    );
    await cards.first().click();
    await confirm.click();
    assert.equal(await detailToll.innerText(), "1,000원");
    await button(page, "이전 화면으로").click();
    await rerun({
      ...comparison,
      routes: comparison.routes.slice(0, 2).map((route, i) => ({
        ...route,
        left_turns: 0,
        right_turns: i === 0 ? 0 : null,
        uturns: 0,
        toll_krw: i === 1 ? null : route.toll_krw,
      })),
      recommended_route_id: null,
      allowed_extra_sec: 0,
    });
    await cards.last().waitFor();
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.last().locator(".compare-card-toll").innerText(), "통행료 정보 없음");
    assert(await confirm.isDisabled());
    assert.equal(await page.getByText("성향 추천", { exact: true }).count(), 0);
    await compareAll.check();
    assert(
      (await graph
        .locator(".compare-metric")
        .getByText("0", { exact: true })
        .count()) >= 5,
    );
    assert(await graph.getByText("정보 없음", { exact: true }).isVisible());
    await button(page, "비교 기준 보기").click();
    assert(await dialog.getByText("최대 0분").isVisible());
    await button(page, "비교 기준 닫기").click();
    await cards.last().click();
    await confirm.click();
    assert.equal(await detailToll.innerText(), "정보 없음");
    await button(page, "이전 화면으로").click();
    await rerun({
      ...comparison,
      routes: [],
      fastest_route_id: null,
      recommended_route_id: null,
    });
    await page.getByText("경로를 찾지 못했어요", { exact: true }).waitFor();
    assert(await confirm.isDisabled());
    await rerun(null);
    await button(page, "다시 시도").waitFor();
    assert(await confirm.isDisabled());
    response = comparison;
    await button(page, "다시 시도").click();
    await cards.last().waitFor();
    assert(await confirm.isDisabled());
  } finally {
    await context.close();
  }
}

function button(page, name) {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

function supplyOrigin(page) {
  return page.context().setGeolocation({
    latitude: places[0].latitude, longitude: places[0].longitude, accuracy: 3,
  });
}

async function choosePlaces(page) {
  await button(page, "로그인 없이 시작하기").click();
  await page.context().grantPermissions(["geolocation"]);
  await supplyOrigin(page);
  const place = places[1];
  await button(page, "목적지").click();
  await page.getByRole("textbox").fill(place.name);
  await button(page, "검색").click();
  await page.locator("button[data-place-name]").filter({ hasText: place.name }).click();
}

async function compare(page) {
  await supplyOrigin(page);
  await button(page, /나에게 맞는 길 찾기/).click();
  await page.getByRole("radio").last().waitFor();
}

async function repeatedComparisonFolds(page, native) {
  const shell = page.locator(".screen-compare");
  const grip = button(page, "경로 비교 패널");
  const canvas = shell.locator(native ? ".native-map-slot" : '[aria-label="지도 SDK 영역"]');
  const first = await canvas.boundingBox();
  assert.equal(first.height, 844, "SDK tiles must already cover the largest exposed map area");
  const stops = [
    ["ArrowDown", "compact"], ["ArrowUp", "collapsed"], ["ArrowUp", "expanded"],
    ["ArrowUp", "full"], ["ArrowDown", "expanded"], ["ArrowDown", "collapsed"],
  ];
  for (let cycle = 0; cycle < 2; cycle++) {
    for (const [key, mode] of stops) {
      await grip.press(key);
      await shell.locator(`.route-compare[data-panel="${mode}"]`).waitFor();
      await shell.evaluate(async (el) => {
        await new Promise(requestAnimationFrame);
        await Promise.all(el.getAnimations().map((anim) => anim.finished.catch(() => {})));
      });
      const rect = await canvas.boundingBox();
      assert.deepEqual(rect, first, `folding to ${mode} resized the tile surface`);
      const sheet = await shell.locator("> aside").boundingBox();
      assert(sheet.y >= 0 && sheet.y <= rect.y + rect.height);
      assert(Math.abs(sheet.y + sheet.height - 844) < 1, "the sheet must reach the viewport bottom");
      if (mode === "expanded") {
        assert(await page.getByRole("region", {name:"경로별 비교 그래프"}).isVisible());
        assert(await button(page, "선택한 경로 확인").isDisabled());
      }
      if (native) {
        await page.waitForFunction(({ top, height }) => {
          const layout = window.trafficBridgeTest.layouts.at(-1);
          return layout?.visible && layout?.comparison && layout.height === height &&
            Math.abs(layout.comparisonPaddingBottom - Math.min(height - 64, height - top)) < 1 &&
            layout.blocked.some((rect) => Math.abs(rect.y - top) < 1);
        }, { top: sheet.y, height: first.height });
      }
    }
  }
  const all = page.getByRole("checkbox", { name: "전체 비교해보기" });
  if (await all.isChecked()) await all.uncheck();
  assert.equal(await page.getByRole("radio", {checked:true}).count(), 0);
}

async function webTraffic(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  try {
    let mode = "REAL";
    let shareFirstSegment = false;
    let incidentsExpire = false;
    let resumeAnalysis;
    let holdAnalysis = true;
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.host === "dapi.kakao.com" && url.pathname === "/v2/maps/sdk.js")
        return route.fulfill({
          contentType: "application/javascript",
          body: sdk,
        });
      if (url.origin !== base) return route.abort();
      if (url.pathname === "/api/v1/preferences")
        return route.fulfill({ json: preferences });
      if (url.pathname === "/api/v1/places") {
        const items = places.filter((p) =>
          p.name.includes(url.searchParams.get("q")),
        );
        return route.fulfill({ json: { mode, items } });
      }
      if (url.pathname === "/api/v1/routes/analyze") {
        if (holdAnalysis) await new Promise(resolve => { resumeAnalysis = resolve; });
        const routes = shareFirstSegment ? comparison.routes.map((row, i) => i === 1
          ? { ...row, geometry: [first[0], first[1], ...second.slice(2)] }
          : row) : comparison.routes;
        const timedRoutes = incidentsExpire ? routes.map(route => ({
          ...route,
          incidents: route.incidents && { ...route.incidents, valid_until: new Date(Date.now() + 60_000).toISOString() },
        })) : routes;
        return route.fulfill({ json: { ...comparison, mode, routes: timedRoutes } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${base}/qa/member-guides-fixture.html`);
    await page.getByRole("list", { name: legendName }).waitFor();
    const guidanceLines = await page.evaluate(() => window.trafficTestLines
      .filter(({ map }) => map)
      .map(({ strokeColor, strokeWeight }) => [strokeColor, strokeWeight]));
    assert.deepEqual(guidanceLines, [
      ["#ffffff", 24], ["#2455AF", 16],
      [color.clear, 16], [color.slow, 16], [color.heavy, 16],
    ]);
    const unknownSwatch = page.getByRole("listitem").filter({ hasText: "정보 없음" }).locator("span");
    assert.equal(await unknownSwatch.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(36, 85, 175)");
    console.log("PASS: guidance blue gaps, traffic colors, double stroke widths and matching legend");
    await page.goto(base);
    await choosePlaces(page);
    await page.waitForFunction(({ latitude, longitude }) =>
      window.trafficMapLevel === 4 &&
      window.trafficMapCenter?.latitude === latitude &&
      window.trafficMapCenter?.longitude === longitude, places[1]);
    const homePin = page.locator('.home-map [aria-label="도착"]');
    assert.equal(await homePin.getAttribute("width"), "72");
    assert.equal(await homePin.getAttribute("height"), "84");
    await page.setViewportSize({ width: 390, height: 844 });
    await supplyOrigin(page);
    const pendingAnalysis = page.waitForRequest(request => request.url().endsWith("/api/v1/routes/analyze"));
    await button(page, /나에게 맞는 길 찾기/).click();
    await pendingAnalysis;
    await page.locator(".compare-loading").waitFor();
    const pendingStart = page.getByRole("img", { name: "출발", exact: true });
    const pendingEnd = page.getByRole("img", { name: "도착", exact: true });
    await pendingStart.waitFor();
    assert.equal(await pendingStart.getAttribute("width"), "68");
    assert.equal(await pendingEnd.getAttribute("width"), "72");
    assert.equal(await pendingStart.locator(".route-departure-disc").count(), 1);
    assert.equal(await pendingEnd.locator(".route-destination-pin").count(), 1);
    if (process.env.DRIVEUP_COMPARE_SCREENSHOTS) {
      await fs.mkdir(process.env.DRIVEUP_COMPARE_SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.DRIVEUP_COMPARE_SCREENSHOTS, "00-loading-icons.png"),
        animations: "disabled" });
    }
    holdAnalysis = false;
    resumeAnalysis();
    await page.getByRole("radio").last().waitFor();
    await page.waitForFunction(() => window.trafficMapPadding?.bottom >= 330);
    assert(await page.getByText("위로 올려 그래프 보기", {exact:true}).isVisible());
    await button(page, "그래프 안내 닫기").click();
    assert.equal(await page.getByText("위로 올려 그래프 보기", {exact:true}).count(), 0);
    await repeatedComparisonFolds(page, false);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const legend = page.getByRole("list", { name: legendName });
    assert.equal(await legend.count(), 0);
    for (const name of ["출발", "도착"]) {
      const marker = page.getByRole("img", { name, exact: true });
      assert.equal(await marker.getAttribute("width"), name === "출발" ? "68" : "72");
      assert.equal(await marker.getAttribute("height"), name === "출발" ? "68" : "84");
    }
    const flag = page.getByRole("img", { name: "도착", exact: true });
    assert.equal(await flag.getAttribute("data-overlay-order"), "36");
    assert.equal(await flag.locator(".route-destination-pin").getAttribute("fill"), "#254E8C");
    assert.equal(await flag.locator(".route-finish-cloth").evaluate(
      (el) => getComputedStyle(el).animationName,
    ), "route-flag-wave");

    const line = (strokeColor, geometry, zIndex, strokeWeight = 6) => ({
      strokeColor,
      geometry,
      zIndex,
      strokeWeight,
    });
    const trafficLines = (geometry, spans) => [
      line(color.unknown, geometry, 11),
      ...spans.map(({ start_index, end_index, level }) =>
        line(color[level], geometry.slice(start_index, end_index + 1), 11),
      ),
    ];
    async function check(index, expected, showsLegend) {
      await page.locator(".compare-card").nth(index).click();
      await page.waitForFunction(
        ({ colors, expected }) => {
          const actual = window.trafficTestLines
            .filter(
              (item) =>
                item.map &&
                item.zIndex >= 10 &&
                colors.includes(item.strokeColor),
            )
            .map(({ strokeColor, path, zIndex, strokeWeight }) => ({
              strokeColor,
              geometry: path,
              zIndex,
              strokeWeight,
            }));
          return JSON.stringify(actual) === JSON.stringify(expected);
        },
        {
          colors: [
            color.clear,
            color.slow,
            color.heavy,
            color.unknown,
            ...color.series,
          ],
          expected,
        },
      );
      assert.equal(await flag.count(), 1);
      assert.equal(await flag.getAttribute("width"), "72");
      assert.equal(await flag.getAttribute("height"), "84");
      if (showsLegend) {
        assert.deepEqual(await legend.getByRole("listitem").allTextContents(), [
          "원활",
          "서행",
          "정체",
          "정보 없음",
        ]);
      } else {
        assert.equal(await legend.count(), 0);
      }
    }

    await check(
      0,
      [
        line(color.series[0], first, 10, 8),
        ...trafficLines(first, firstTraffic),
      ],
      true,
    );
    assert.equal(await page.locator('.route-event-pin[data-kind="construction"] svg').count(), 1);
    const activePin = page.locator('.route-event-pin[data-kind="construction"]');
    assert.match(await activePin.getAttribute("aria-label"), /^도로 공사/);
    assert.equal(await activePin.locator(".route-event-pin-outline").count(), 1);
    assert.equal(await activePin.locator("svg").evaluate(el => getComputedStyle(el).width), "70px");
    assert.equal(await page.locator(".route-event-pin").count(), 1);
    assert.equal(await page.locator(".route-hotspot-pin").count(), 0);
    assert.equal(await page.locator(".compare-card").first().getByText("출발 후 230m").count(), 0);
    await button(page, "도로·안전").click();
    const events = page.getByRole("region", { name: "실시간 사고·공사" });
    await events.locator("summary").click();
    assert(await events.getByText("출발 후 230m").isVisible());
    assert.equal(await page.getByText("출발 후 1.5km").count(), 0);
    await button(page, "선택한 경로 확인").click();
    const live = page.locator(".route-incidents:not(.route-incident-history)");
    const history = page.locator(".route-incident-history");
    await live.locator("summary").click();
    assert(await live.getByText("도로 공사", { exact: true }).isVisible());
    assert(await live.getByText("출발 후 230m").isVisible());
    assert.equal(await live.getByText("경기도교통정보센터", { exact: false }).count(), 0);
    assert(await history.getByText("지난 사고·공사 기록").isVisible());
    assert(await history.getByText("11월 30일에 확인한 기록이에요.").isVisible());
    await history.locator("summary").click();
    assert(await history.getByText("교통사고", { exact: true }).isVisible());
    assert(await history.getByText("출발 후 1.5km").isVisible());
    assert(await history.getByText("기록 도로").isVisible());
    assert.equal(await history.locator("time").textContent(), "11월 30일 04:25");
    assert.equal(await history.getByText("국가교통정보센터", { exact: true }).count(), 0);
    await button(page, "이전 화면으로").click();
    const fits = await page.evaluate(() => window.trafficFitCount);
    await check(
      1,
      [
        line(color.series[1], second, 10, 8),
        ...trafficLines(second, secondTraffic),
      ],
      true,
    );
    assert.equal(await page.evaluate(() => window.trafficFitCount), fits);
    assert.equal(await page.locator(".route-event-pin").count(), 0);
    const marker = page.getByRole("img", { name: /사고 다발 구간 · 후보 B/ });
    await marker.waitFor();
    assert.equal(await marker.locator("path").first().getAttribute("fill"), "white");
    assert.equal(await marker.getAttribute("width"), "56");
    assert.equal(await marker.evaluate((el) => el.style.color), "rgb(23, 101, 190)");
    const hotspots = page.getByRole("region", { name: "사고 다발 구간" });
    await button(page, "도로·안전").click();
    assert(await hotspots.locator("details").evaluate(el => el.open));
    assert(await hotspots.getByText("시험 교차로 부근").isVisible());
    assert(await hotspots.getByText(/출발 후 약 1.2km.*고령자 보행 사고 5건/).isVisible());
    assert.equal(await hotspots.getByText(/2024년|한국도로교통공단/).count(), 0);
    await button(page, "선택한 경로 확인").click();
    await marker.waitFor({ state: "detached" });
    await button(page, "이전 화면으로").click();
    await check(2, [line(color.series[2], third, 10, 8)], false);
    assert.equal(await marker.count(), 0);
    await button(page, "도로·안전").click();
    assert(await page.getByText("현재 실시간 사고·공사 정보는 경기도만 지원해요.").isVisible());
    await button(page, "이전 화면으로").click();
    mode = "REPLAY";
    await compare(page);
    await check(0, [line(color.series[0], first, 10, 8)], false);
    await button(page, "이전 화면으로").click();
    mode = "REAL";
    shareFirstSegment = true;
    await compare(page);
    const routeStrokes = () => page.evaluate(() => window.trafficTestLines
      .filter(({ map, strokeColor }) => map && strokeColor !== "#ffffff")
      .map(({ strokeColor, strokeWeight, path }) => ({ strokeColor, strokeWeight, path })));
    await page.waitForFunction(() => window.trafficTestLines.filter(
      ({ map, strokeWeight }) => map && strokeWeight === 8,
    ).length === 3);
    assert.equal(await marker.count(), 0);
    const pair = (await routeStrokes()).slice(0, 2);
    assert.deepEqual(pair.map(({ strokeColor, strokeWeight }) => [strokeColor, strokeWeight]),
      [[color.series[0], 8], [color.series[1], 8]]);
    assert.deepEqual(pair[0].path.slice(0, 2), pair[1].path.slice(0, 2));
    assert.notDeepEqual(pair[0].path, pair[1].path);
    assert.equal((await routeStrokes()).length, 3);
    await page.locator(".compare-card").first().click();
    await page.waitForFunction(() => window.trafficTestLines.some(
      (item) => item.map && item.strokeWeight === 3 && item.strokeOpacity < 0.5,
    ));
    const all = page.getByRole("checkbox", { name: "전체 비교해보기" });
    await all.check();
    await page.waitForFunction(() => window.trafficTestLines.filter(
      ({ map, strokeWeight }) => map && strokeWeight === 8,
    ).length === 3);
    assert.equal((await routeStrokes()).length, 3);
    await marker.waitFor();
    await all.uncheck();
    await marker.waitFor({ state: "detached" });
    await button(page, "이전 화면으로").click();
    incidentsExpire = true;
    await page.clock.install({ time: new Date() });
    await compare(page);
    await page.locator(".compare-card").first().click();
    const currentPins = page.locator(".route-event-pin");
    await currentPins.waitFor();
    await page.clock.fastForward(65_000);
    await currentPins.waitFor({ state: "detached" });
    assert.equal(await page.locator(".compare-card").getByText("출발 후 230m").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function nativeTraffic(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const origin = "https://appassets.androidplatform.net";
  try {
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      await route.fulfill({
        response: await context.request.get(base + url.pathname + url.search),
      });
    });
    await context.addInitScript(
      ({ comparison, places, preferences }) => {
        const test = (window.trafficBridgeTest = {
          messages: [],
          layouts: [],
          mode: "REAL",
          holdAnalysis: true,
        });
        const bridge = (window.DriveUpNative = {
          onmessage: null,
          postMessage(message) {
            const { id, action, payload } = JSON.parse(message);
            let data = { accepted: true, revision: payload.revision };
            if (action === "auth.status")
              data = { enabled: false, signed_in: false };
            if (action === "places")
              data = {
                mode: test.mode,
                items: places.filter((p) => p.name.includes(payload.q)),
              };
            if (action === "preferences") data = preferences;
            if (action === "location.begin") data = {
              request_id: payload.request_id,
              supported: true,
              precise_permission: true,
              gps_enabled: true,
              permission_state: "PRECISE",
              cleanup_pending: false,
            };
            if (action === "location.current") data = {
              request_id: payload.request_id,
              source: "LIVE", mocked: false,
              latitude: places[0].latitude, longitude: places[0].longitude,
              accuracy_m: 3, age_ms: 0, captured_at_ms: Date.now(),
            };
            if (action === "analyze") data = { ...comparison, mode: test.mode };
            if (action === "map.layout") test.layouts.push(payload);
            if (action === "map.routes") test.messages.push(payload);
            const reply = () => bridge.onmessage({ data: JSON.stringify({ id, ok: true, data }) });
            if (action === "analyze" && test.holdAnalysis) {
              test.releaseAnalysis = reply;
            } else {
              queueMicrotask(reply);
            }
          },
        });
      },
      { comparison, places, preferences },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/?native=1");
    await choosePlaces(page);
    const setMode = (mode) =>
      page.evaluate((value) => {
        window.trafficBridgeTest.mode = value;
      }, mode);
    await supplyOrigin(page);
    await button(page, /나에게 맞는 길 찾기/).click();
    await page.locator(".compare-loading").waitFor();
    await page.waitForFunction(() => {
      const { messages, releaseAnalysis } = window.trafficBridgeTest;
      const payload = messages.at(-1);
      return releaseAnalysis && payload?.comparison && payload.origin && payload.destination &&
        payload.routes.length === 0 && !payload.selectable;
    });
    await page.evaluate(() => {
      const test = window.trafficBridgeTest;
      test.holdAnalysis = false;
      test.releaseAnalysis();
    });
    await page.getByRole("radio").last().waitFor();
    const legend = page.getByRole("list", { name: legendName });
    const layout = await page.waitForFunction(() => {
      const current = window.trafficBridgeTest.layouts.at(-1);
      return current?.visible && current.comparison ? current : null;
    });
    const comparisonLayout = await layout.jsonValue();
    assert.equal(comparisonLayout.backdrop, true);
    await repeatedComparisonFolds(page, true);
    const grip = await button(page, "경로 비교 패널").boundingBox();
    assert(
      comparisonLayout.blocked.some(
        ({ y, height }) => y <= grip.y + 1 && y + height >= grip.y + grip.height,
      ),
    );

    async function check(index, mode, id, expected) {
      await page.locator(".compare-card").nth(index).click();
      const handle = await page.waitForFunction(
        ({ mode, id }) => {
          const message = window.trafficBridgeTest.messages.at(-1);
          return message?.source === mode && message.selectedRouteId === id
            ? message
            : null;
        },
        { mode, id },
      );
      const payload = await handle.jsonValue();
      assert(payload.comparison);
      assert(payload.selectable);
      assert.deepEqual(
        payload.routes.map((route) => route.presentation),
        color.series.map((seriesColor, i) => ({
          letter: "ABC"[i],
          color: seriesColor,
        })),
      );
      assert.deepEqual(
        payload.routes.map((route) => route.geometry),
        [first, second, third],
      );
      assert.deepEqual(
        payload.routes
          .filter((route) => Object.hasOwn(route, "traffic_segments"))
          .map(({ traffic_segments, id }) => ({ id, traffic_segments })),
        expected ? [{ id, traffic_segments: expected }] : [],
      );
      assert.equal(await legend.count(), expected ? 1 : 0);
    }

    await check(0, "REAL", "first", firstTraffic);
    const nativeIncidents = await page.evaluate(() =>
      window.trafficBridgeTest.messages.at(-1).routes.flatMap(route => route.incidents ?? []));
    assert.deepEqual(nativeIncidents, [
      { kind: "construction", point: first[2] },
    ]);
    await button(page, "비교 기준 보기").click();
    const criteria = page.getByRole("dialog", { name: "비교 기준" });
    await criteria.waitFor();
    assert(await criteria.getByText("경로를 고르는 기준").isVisible());
    assert.equal(await criteria.getByRole("heading", { name: /추천/ }).count(), 0);
    assert.equal(
      await page.evaluate(() =>
        window.dispatchEvent(new Event("driveup-back", { cancelable: true })),
      ),
      false,
    );
    await criteria.waitFor({ state: "hidden" });
    assert(await page.getByRole("radio").first().isChecked());
    await check(1, "REAL", "second", secondTraffic);
    const readHotspots = () => page.evaluate(() => window.trafficBridgeTest.messages.at(-1).routes
      .filter(route => route.hotspots).map(({ id, hotspots }) => ({ id, hotspots })));
    assert.deepEqual(await readHotspots(), [{ id: "second", hotspots: [second[3]] }]);
    await check(2, "REAL", "invalid", null);
    assert.deepEqual(await readHotspots(), []);
    await page.evaluate(() => {
      const { owner, revision } = window.trafficBridgeTest.messages.at(-1);
      const select = (value) =>
        window.dispatchEvent(
          new CustomEvent("driveup-map-route-select", { detail: value }),
        );
      select({ owner, revision: revision - 1, routeId: "first" });
    });
    assert(await page.getByRole("radio").nth(2).isChecked());
    await page.evaluate(() => {
      const { owner, revision } = window.trafficBridgeTest.messages.at(-1);
      window.dispatchEvent(
        new CustomEvent("driveup-map-route-select", {
          detail: { owner, revision, routeId: "first" },
        }),
      );
    });
    await page.waitForFunction(
      () => document.querySelector('input[value="first"]').checked,
    );
    await button(page, "이전 화면으로").click();
    await setMode("REPLAY");
    await compare(page);
    await check(0, "REPLAY", "first", null);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

(async () => {
  const { createServer } = await import("vite");
  const root = path.resolve(__dirname, "..");
  Object.assign(process.env, {
    DRIVEUP_NATIVE_QA: "true",
    VITE_DRIVEUP_API_MODE: "http",
    VITE_DRIVEUP_API_BASE_URL: "/",
    VITE_DRIVEUP_REPLAY: "false",
    VITE_DRIVEUP_SOCIAL_AUTH: "false",
    VITE_KAKAO_JAVASCRIPT_KEY: "MAP_DOUBLE",
  });
  const server = await createServer({
    root,
    cacheDir: path.join(root, "node_modules/.vite-route-traffic-test"),
    envDir: false,
    server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
  });
  let browser;
  try {
    await server.listen();
    const { parseIncidentReport } = await server.ssrLoadModule("/src/map/routeIncidents.ts");
    const legacy = parseIncidentReport({ status: "available", items: [] });
    assert.equal(legacy?.status, "available");
    const mixed = parseIncidentReport({ status: "partial", source: "its_and_gyeonggi", items: [
      { ...comparison.routes[0].incidents.items[0], source: "gyeonggi" },
      { ...comparison.routes[0].incidents.items[0], source: "its", kind: "accident" },
    ] });
    assert.equal(mixed.source, "its_and_gyeonggi");
    assert.deepEqual(mixed.items.map(item => item.source), ["gyeonggi", "its"]);
    const { routeDifferences } = await server.ssrLoadModule("/src/lib/routeDifferences.ts");
    const b = { duration_sec: 1747, left_turn_count: 3, right_turn_count: 2, complex_maneuvers: 6, toll_krw: 1000 };
    const c = { duration_sec: 1858, left_turn_count: 4, right_turn_count: 4, complex_maneuvers: 5, toll_krw: 0 };
    assert.deepEqual(routeDifferences(b, c), ["1분 51초 빠름", "좌회전 1회 적음", "우회전 2회 적음"]);
    assert.deepEqual(routeDifferences(c, b), ["복잡 안내 1회 적음", "통행료 0원"]);
    assert.deepEqual(routeDifferences({complex_maneuvers: null, congestion: null}, {complex_maneuvers: 4, congestion: 1}), []);
    assert.deepEqual(routeDifferences({selection_basis: "comparison", duration_sec: 1865}, {duration_sec: 1800}), ["1분 5초 더 걸림"]);
    assert.deepEqual(routeDifferences({selection_basis: "comparison", duration_sec: null}, {duration_sec: 1800}), []);
    const base = "http://127.0.0.1:" + server.httpServer.address().port;
    browser = await chromium.launch({
      channel:
        process.env.PLAYWRIGHT_CHANNEL ||
        (process.platform === "win32" ? "msedge" : "chromium"),
      headless: true,
    });
    await webTraffic(browser, base);
    console.log("PASS: web destination focus, anchored endpoint symbols, and live route notices");
    await mobileComparison(browser, base);
    await nativeTraffic(browser, base);
    console.log(
      "PASS: REAL selected-path colors and spans, candidate changes, gray gaps, malformed metadata fallback, REPLAY colors preserved, native payload only for selected REAL route (SDK and bridge doubles)",
    );
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

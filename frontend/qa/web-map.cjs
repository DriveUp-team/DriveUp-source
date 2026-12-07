// TEST DOUBLE ONLY: verifies official SDK calls with real local REPLAY responses.
// Does NOT verify Kakao tiles, SDK authentication, actual rendering or touch gestures.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { assertCandidates, assertRightTurnChoices, assertZeroAllowance } = require("./candidate-contract.cjs");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const { normalCompare } = require("./normal-flow.cjs");

const stub = `(() => {
const state = window.__sdkTest = {lines:[],markers:[],maps:[],listeners:[],relayouts:0,bounds:[]};
class LatLng {constructor(lat,lng){this.lat=lat;this.lng=lng;} getLat(){return this.lat;} getLng(){return this.lng;}}
class Bounds {constructor(){this.points=[];} extend(p){this.points.push(p);} isEmpty(){return !this.points.length;}}
class Map {constructor(node,options){this.level=options.level;state.maps.push(this);node.textContent='TEST SDK DOUBLE — not a real map';} setBounds(b){state.bounds.push(b.points);} relayout(){state.relayouts++;} setLevel(n){this.level=n;} getLevel(){return this.level;}}
class Polyline {constructor(options){Object.assign(this,options);state.lines.push(this);} setMap(map){this.map=map;}}
class Marker {constructor(options){Object.assign(this,options);state.markers.push(this);} setMap(map){this.map=map;}}
class CustomOverlay {constructor(options){Object.assign(this,options);(state.turns??=[]).push(this);} setMap(map){this.map=map;}}
const event={addListener(target,type,callback){state.listeners.push({target,type,callback});if(type==='tilesloaded')queueMicrotask(callback);},removeListener(target,type,callback){state.listeners=state.listeners.filter(x=>x.target!==target||x.type!==type||x.callback!==callback);}};
window.kakao={maps:{load:callback=>callback(),LatLng,LatLngBounds:Bounds,Map,Polyline,Marker,CustomOverlay,event}};
})();`;

(async () => {
  const root = path.resolve(__dirname, "..");
  const server = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--port", "5174"],
    {
      cwd: root,
      env: {
        ...process.env,
        VITE_DRIVEUP_API_MODE: "http",
        VITE_DRIVEUP_API_BASE_URL: "/",
        VITE_DRIVEUP_REPLAY: "true",
        VITE_KAKAO_JAVASCRIPT_KEY: "TEST_DOUBLE_ONLY",
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  let browser;
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        if ((await fetch("http://127.0.0.1:5174/health")).ok) break;
      } catch {}
      if (attempt === 79) throw Error("test Vite server unavailable");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    const external = [],
      errors = [];
    let sdkRequests = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.hostname === "dapi.kakao.com" &&
        url.pathname === "/v2/maps/sdk.js"
      ) {
        sdkRequests++;
        return route.fulfill({
          contentType: "application/javascript",
          body: stub,
        });
      }
      if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
        external.push(url.hostname);
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:5174/");
    await page
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    await page
      .locator('[data-map-state="tiles-loaded"]:visible')
      .first()
      .waitFor();
    async function compare(id, extra = 10, prefs = {}) {
      const { res, body } = await normalCompare(page, id, extra, prefs);
      if (res.ok()) assertCandidates(body);
      // React SDK effect must have caught up, with all previous overlays detached.
      await page.waitForFunction(
        (count) => window.__sdkTest.lines.filter((l) => l.map).length === count,
        (body.routes?.length ?? 0) * 2,
      );
      return body;
    }
    // Every requested candidate, including zero-left, must use its own exact
    // original guide coordinates and order. SDK is still a test double.
    const turnResults = [];
    const activeTurns = () =>
      page.evaluate(
        () => (window.__sdkTest.turns ?? []).filter((t) => t.map).length,
      );
    async function checkTurns(body, index) {
      const route = body.routes[index];
      const evidence = await (
        await page.request.get(
          `http://127.0.0.1:5174/api/v1/replay/maneuvers?route_id=${route.id}`,
        )
      ).json();
      await page.getByRole("radio").nth(index).click();
      const toggle = page.getByRole("button", {
        name: "좌회전 위치 표시",
        exact: true,
      });
      if ((await toggle.getAttribute("aria-pressed")) !== "true")
        await toggle.click();
      await page.waitForFunction(
        (points) =>
          JSON.stringify(
            (window.__sdkTest.turns ?? [])
              .filter((t) => t.map)
              .map((t) => ({
                number: Number(t.content.textContent.split(" ")[1]),
                latitude: t.position.lat,
                longitude: t.position.lng,
              })),
          ) === JSON.stringify(points),
        evidence.points,
      );
      await page
        .getByText(
          `좌회전 안내 ${evidence.count}회 · ${evidence.points.length}곳 표시`,
          { exact: true },
        )
        .waitFor();
      assert.equal(evidence.count, route.left_turns);
      assert.equal(evidence.count, evidence.points.length);
      assert.deepEqual(
        evidence.points.map((p) => p.number),
        Array.from({ length: evidence.count }, (_, i) => i + 1),
      );
      return evidence;
    }
    for (const id of ["S01", "L01", "M09", "ML12", "S07"]) {
      const body = await compare(id);
      for (let index = 0; index < body.routes.length; index++) {
        const evidence = await checkTurns(body, index);
        turnResults.push({
          sample: id,
          candidate: index + 1,
          count: evidence.count,
          exact_positions: true,
        });
      }
    }
    // Start a delayed old-candidate response, then select another candidate.
    // A late response cannot repaint the old guide points.
    const twoChoiceSample = turnResults.find((row) => row.candidate === 2);
    assert.ok(twoChoiceSample, "a replay sample with two offered choices is required for the selection race");
    const raceBody = await compare(twoChoiceSample.sample);
    await checkTurns(raceBody, 0);
    const toggle = page.getByRole("button", {
      name: "좌회전 위치 표시",
      exact: true,
    });
    await toggle.click();
    let release, captured;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const capturedResponse = new Promise((resolve) => {
      captured = resolve;
    });
    let held = false;
    const delayHandler = async (request) => {
      if (held || !request.request().url().includes(raceBody.routes[0].id))
        return request.continue();
      held = true;
      const response = await request.fetch();
      captured();
      await gate;
      // React aborting the obsolete request can close this route before fulfilment.
      await request.fulfill({ response }).catch(() => {});
    };
    await page.route("**/api/v1/replay/maneuvers?*", delayHandler);
    await toggle.click();
    await capturedResponse;
    await checkTurns(raceBody, 1);
    release();
    await page.unroute("**/api/v1/replay/maneuvers?*", delayHandler, {
      behavior: "wait",
    });
    await checkTurns(raceBody, 1);
    await page.evaluate((geometry) => {
      const listener = window.__sdkTest.listeners.find(
        (entry) =>
          entry.type === "click" &&
          entry.target.map &&
          entry.target.path &&
          JSON.stringify(
            entry.target.path.map((p) => ({
              latitude: p.lat,
              longitude: p.lng,
            })),
          ) === JSON.stringify(geometry),
      );
      if (!listener) throw Error("candidate line listener missing");
      listener.callback();
    }, raceBody.routes[0].geometry);
    await page.waitForFunction(
      () =>
        document
          .querySelector('[role="radio"]')
          ?.getAttribute("aria-checked") === "true",
    );
    await checkTurns(raceBody, 0);
    // Change only the destination while keeping the same origin.
    const l01 = (
      await (
        await page.request.get("http://127.0.0.1:5174/api/v1/replay/samples")
      ).json()
    ).items.find((s) => s.id === "L01");
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "목적지", exact: true }).click();
    await page.getByRole("textbox").fill(l01.destination.name);
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page
      .locator("button[data-place-name]")
      .filter({ has: page.getByText(l01.destination.name, { exact: true }) })
      .first()
      .click();
    await page.waitForFunction(() =>
      (window.__sdkTest.turns ?? []).every((t) => !t.map),
    );
    assert.equal(await activeTurns(), 0);
    const beforeOriginChange = await compare("S01");
    await checkTurns(beforeOriginChange, 0);
    // A changed origin clears all old guide overlays before the next analysis.
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "출발지", exact: true }).click();
    await page.getByRole("textbox").fill("대전역");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page
      .locator("button[data-place-name]")
      .filter({ has: page.getByText("대전역", { exact: true }) })
      .first()
      .click();
    await page.waitForFunction(() =>
      (window.__sdkTest.turns ?? []).every((t) => !t.map),
    );
    assert.equal(await activeTurns(), 0);
    await compare("M09");
    await compare("ML03");
    assert.equal(await activeTurns(), 0);
    assert.equal(
      await page
        .getByRole("button", { name: "좌회전 위치 표시", exact: true })
        .count(),
      0,
    );
    // Restore the initial toggle state for the older independent map checks.
    await compare("S01");
    if ((await toggle.getAttribute("aria-pressed")) === "true")
      await toggle.click();
    const results = [];
    // Cross-check the displayed choices against original recorded geometries.
    const qualityChecks = [];
    const qualityPath = path.resolve(
      root,
      "../data/private/short_120_20261027/quality_analysis.json",
    );
    let quality;
    try {
      quality = JSON.parse(await fs.readFile(qualityPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (quality) {
      for (const id of ["SHORT-001", "SHORT-074", "SHORT-108"]) {
        const observed = quality.pairs.find((p) => p.id === id);
        const body = await compare(id);
        const index = body.routes.length - 1;
        const selected = body.routes[index];
        const recorded = observed.candidates.find((candidate) => candidate.id === selected.id);
        assert.ok(recorded, "a displayed choice must be an original recorded route");
        assert.deepEqual(selected.geometry, recorded.geometry);
        await page.getByRole("radio").nth(index).click();
        await page
          .locator(`[data-map-route-id="${selected.id}"][aria-pressed="true"]`)
          .waitFor();
        await page.waitForFunction(
          (geometry) =>
            window.__sdkTest.lines.some(
              (line) =>
                line.map &&
                line.strokeColor.toLowerCase() === "#2455af" &&
                JSON.stringify(
                  line.path.map((p) => ({ latitude: p.lat, longitude: p.lng })),
                ) === JSON.stringify(geometry),
            ),
          recorded.geometry,
        );
        qualityChecks.push({
          sample: id,
          selected: recorded.label,
          original_geometry: true,
        });
      }
    }
    const anseongChecks = [];
    let anseong;
    try {
      anseong = JSON.parse(
        await fs.readFile(
          path.resolve(
            root,
            "../data/private/anseong_500_20261028/analysis.json",
          ),
          "utf8",
        ),
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (anseong) {
      const districts = [...new Set(anseong.pairs.map((p) => p.district))];
      for (const district of districts) {
        const observed =
          anseong.pairs.find((p) => p.district === district && p.unique > 1) ||
          anseong.pairs.find((p) => p.district === district && p.unique > 0);
        const body = await compare(observed.id);
        assert.ok(body.routes.length <= observed.unique);
        const index = body.routes.length - 1;
        const selected = body.routes[index];
        const recorded = observed.candidates.find((candidate) => candidate.id === selected.id);
        assert.ok(recorded);
        assert.deepEqual(selected.geometry, recorded.geometry);
        await checkTurns(body, index);
        anseongChecks.push({
          sample: observed.id,
          district,
          candidates: body.routes.length,
          geometry_exact: true,
          guide_points_exact: true,
        });
      }
      const leftToggle = page.getByRole("button", {
        name: "좌회전 위치 표시",
        exact: true,
      });
      if ((await leftToggle.getAttribute("aria-pressed")) === "true")
        await leftToggle.click();
    }
    for (const [id, sourceCount] of [
      ["S01", 2],
      ["M07", 3],
      ["M09", 3],
      ["XL06", 2],
      ["ML12", 2],
      ["S07", 1],
      ["ML03", 0],
      ["SHORT-001", 2],
      ["SHORT-018", 2],
      ["SHORT-036", 1],
      ["SHORT-040", 1],
      ["SHORT-047", 0],
      ["SHORT-013", 3],
      ["SHORT-065", 2],
      ["SHORT-068", 2],
      ["SHORT-098", 2],
      ["SHORT-108", 2],
      ["SHORT-049", 0],
    ]) {
      const body = await compare(id);
      const count = body.routes?.length ?? 0;
      assert.ok(sourceCount ? count >= 1 && count <= sourceCount : count === 0);
      const actual = await page.evaluate(() => ({
        paths: window.__sdkTest.lines
          .filter((l) => l.map && l.strokeColor !== "#ffffff")
          .map((l) =>
            l.path.map((p) => ({ latitude: p.lat, longitude: p.lng })),
          ),
        markers: window.__sdkTest.markers
          .filter((m) => m.map)
          .map((m) => ({
            title: m.title,
            latitude: m.position.lat,
            longitude: m.position.lng,
          })),
        oldListeners: window.__sdkTest.listeners.filter(
          (l) =>
            l.target instanceof window.kakao.maps.Polyline && !l.target.map,
        ).length,
      }));
      assert.deepEqual(actual.paths, body.routes?.map((r) => r.geometry) ?? []);
      assert.equal(actual.oldListeners, 0);
      assert.equal(actual.markers.length, 2);
      if (count) {
        assert.equal(body.collection.replay_sample_id, id);
        await page
          .getByRole("radio")
          .nth(count - 1)
          .click();
        await page
          .locator(
            `[data-map-route-id="${body.routes[count - 1].id}"][aria-pressed="true"]`,
          )
          .waitFor();
        // Simulate the SDK's documented Polyline click event, not a legend button.
        await page.evaluate(() => {
          const line = window.__sdkTest.lines.filter(
            (l) => l.map && l.strokeColor !== "#ffffff",
          )[0];
          window.__sdkTest.listeners
            .find((l) => l.target === line && l.type === "click")
            .callback();
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[role="radio"]')
              ?.getAttribute("aria-checked") === "true",
        );
        assert.equal(
          await page
            .locator('[data-map-route-id][aria-pressed="true"]')
            .getAttribute("data-map-route-id"),
          body.routes[0].id,
        );
      }
      results.push({ sample: id, candidates: count, geometry_exact: true });
    }
    const normal = await compare("S01"),
      zero = await compare("S01", 0);
    assertZeroAllowance(normal, zero);
    const defaults = await compare("ML12");
    await page.getByRole("radio").first().click();
    const maneuverResponse = page.waitForResponse((r) =>
      r.url().includes("/api/v1/replay/maneuvers?"),
    );
    await page
      .getByRole("button", { name: "좌회전 위치 표시", exact: true })
      .click();
    const maneuverData = await (await maneuverResponse).json();
    assert.equal(maneuverData.count, defaults.routes[0].left_turns);
    await page.waitForFunction(
      (count) =>
        (window.__sdkTest.turns ?? []).filter((t) => t.map).length === count,
      maneuverData.points.length,
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.__sdkTest.turns
          .filter((t) => t.map)
          .map((t) => ({
            latitude: t.position.lat,
            longitude: t.position.lng,
          })),
      ),
      maneuverData.points.map((p) => ({
        latitude: p.latitude,
        longitude: p.longitude,
      })),
    );
    await page.screenshot({
      path: path.resolve(
        root,
        "../data/private/replay_ui/left-guide-positions.png",
      ),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "좌회전 위치 표시", exact: true })
      .click();
    assert.equal(
      await page.evaluate(
        () => window.__sdkTest.turns.filter((t) => t.map).length,
      ),
      0,
    );
    const right = await compare("ML12", 10, {
      "좌회전 부담": 0,
      "유턴 부담": 0,
      "혼잡 부담": 0,
      "우회전 부담": 4,
      "복잡 안내 부담": 0,
    });
    assertRightTurnChoices(right);
    assert(
      (await page.locator("[data-map-route-id]").allTextContents()).every((s) =>
        !s.includes("추천"),
      ),
    );
    const before = await page.evaluate(
      () => window.__sdkTest.maps.at(-1).level,
    );
    await page.getByRole("button", { name: "확대", exact: true }).click();
    assert.equal(
      await page.evaluate(() => window.__sdkTest.maps.at(-1).level),
      before - 1,
    );
    await page.getByRole("button", { name: "축소", exact: true }).click();
    await page
      .getByRole("button", { name: "경로 전체 보기", exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => window.__sdkTest.relayouts > 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    // Keep selection when moving from comparison to confirmation.
    await page.getByRole("radio").first().click();
    await page
      .getByRole("button", { name: "선택한 경로 확인", exact: true })
      .click();
    assert.equal(sdkRequests, 1);
    const failedPage = await context.newPage();
    await failedPage.route("https://dapi.kakao.com/v2/maps/sdk.js?*", (route) =>
      route.abort(),
    );
    await failedPage.goto("http://127.0.0.1:5174/");
    await failedPage
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    await failedPage
      .locator('[data-map-state="error"]:visible')
      .first()
      .waitFor();
    assert.equal(
      await failedPage.locator('svg[aria-label="디자인용 예시 지도"]').count(),
      0,
    );
    await failedPage.close();
    assert.equal(external.filter((host) => host.includes("kakao")).length, 0);
    assert.deepEqual(errors, []);
    const summary = {
      test_double: true,
      real_tiles_verified: false,
      turn_results: turnResults,
      turn_cleanup_after_origin_change: true,
      turn_cleanup_after_destination_change: true,
      turn_cleanup_after_provider_error: true,
      late_turn_response_discarded: true,
      turn_update_after_line_selection: true,
      results,
      offline_quality_candidate_checks: qualityChecks,
      anseong_district_checks: anseongChecks,
      card_line_sync: true,
      preferences: true,
      resize: true,
      sdk_failure_no_fake_fallback: true,
      external_requests_blocked: external.length,
      sdk_intercepted: sdkRequests,
      pageErrors: errors,
    };
    await fs.writeFile(
      process.env.DRIVEUP_MAP_QA_OUTPUT ||
        path.resolve(
          root,
          "../data/private/replay_ui/web-map-test-double.json",
        ),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

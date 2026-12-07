// Real React flow with native bridge double; all resources remain local.
const { chromium } = require("playwright"),
  fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
(async () => {
  // Synthetic UI contract input by default; never a provider response.
  const places = [
    {
      id: "qa-origin",
      name: "시험 출발지",
      address: "합성 장소",
      latitude: 37.5,
      longitude: 127,
    },
    {
      id: "qa-destination",
      name: "시험 목적지",
      address: "합성 장소",
      latitude: 37.51,
      longitude: 127.01,
    },
  ];
  const geometry = places.map(({ latitude, longitude }) => ({
    latitude,
    longitude,
  }));
  const fixture = process.env.DRIVEUP_SELECTED_REPLAY_FIXTURE
    ? JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, process.env.DRIVEUP_SELECTED_REPLAY_FIXTURE),
          "utf8",
        ),
      )
    : {
        preferences: {
          left_turn: 2,
          uturn: 2,
          congestion: 2,
          max_extra_minutes: 10,
        },
        places,
        result: {
          mode: "REPLAY",
          status: "OK",
          search_id: "qa-search",
          fastest_route_id: "qa-fast",
          recommended_route_id: "qa-easy",
          reason: "합성 UI 검사",
          warnings: [],
          routes: [
            {
              id: "qa-fast",
              duration_sec: 300,
              distance_m: 1400,
              left_turns: 2,
              uturns: 0,
              right_turns: 1,
              congestion: null,
              burden_score: null,
              geometry,
            },
            {
              id: "qa-easy",
              duration_sec: 360,
              distance_m: 1500,
              left_turns: 1,
              uturns: 0,
              right_turns: 2,
              congestion: null,
              burden_score: null,
              geometry,
            },
          ],
        },
      };
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route("**/*", (r) => {
      const url = new URL(r.request().url());
      if (url.hostname !== "appassets.androidplatform.net") return r.abort();
      const base = path.resolve(__dirname, "../dist"),
        target = path.resolve(
          base,
          url.pathname
            .replace(/^\/assets\/ui-preview\//, "")
            .replace(/^\/+/, ""),
        );
      return target.startsWith(base + path.sep) && fs.existsSync(target)
        ? r.fulfill({ path: target })
        : r.abort();
    });
    await context.addInitScript((f) => {
      window.replayCalls = [];
      window.__qaGpsRequests = 0;
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition() {
            window.__qaGpsRequests++;
          },
          watchPosition() {
            window.__qaGpsRequests++;
            return 0;
          },
          clearWatch() {},
        },
      });
      window.DriveUpNative = {
        onmessage: null,
        postMessage(text) {
          const m = JSON.parse(text);
          window.replayCalls.push(m);
          const data =
            m.action === "preferences"
              ? f.preferences
              : m.action === "places"
                ? {
                    mode: "REPLAY",
                    items: f.places.filter((p) => p.name.includes(m.payload.q)),
                  }
                : m.action === "analyze"
                  ? f.result
                  : m.action === "replay.status"
                    ? { mode: "REPLAY", saved_real_guidance: true }
                    : m.action === "replay.guidance.prepare"
                      ? { ticket: "selected-ticket" }
                      : { accepted: true, opened: true };
          setTimeout(
            () =>
              window.DriveUpNative.onmessage?.({
                data: JSON.stringify({ id: m.id, ok: true, data }),
              }),
            0,
          );
        },
      };
    }, fixture);
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(
      "https://appassets.androidplatform.net/assets/ui-preview/index.html?native=1",
    );
    await page
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    for (const [field, place] of [
      ["출발지", fixture.places[0]],
      ["목적지", fixture.places[1]],
    ]) {
      await page.getByRole("button", { name: field, exact: true }).click();
      await page.getByRole("textbox").fill(place.name);
      await page.getByRole("button", { name: "검색", exact: true }).click();
      await page
        .locator("button[data-place-name]")
        .filter({ hasText: place.name })
        .first()
        .click();
    }
    await page.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
    const card = page.getByRole("radio").last();
    await card.click();
    const selected = await card.getAttribute("data-route-card-id");
    await page.getByRole("button", { name: /선택.*경로.*확인/ }).click();
    await page
      .getByRole("button", { name: "선택 경로 REPLAY 시작", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "위치 권한 허용", exact: true })
        .count(),
      0,
    );
    await page
      .getByRole("button", { name: "선택 경로 REPLAY 시작", exact: true })
      .click();
    await page.waitForFunction(() =>
      window.replayCalls.some((m) => m.action === "replay.guidance.open"),
    );
    const calls = await page.evaluate(() => window.replayCalls),
      prepare = calls.find((m) => m.action === "replay.guidance.prepare");
    assert.equal(prepare.payload.route_id, selected);
    assert.equal(prepare.payload.search_id, fixture.result.search_id);
    assert.equal(prepare.payload.route_version, 1);
    assert.equal(
      calls.find((m) => m.action === "replay.guidance.open").payload.ticket,
      "selected-ticket",
    );
    assert.equal(await page.evaluate(() => window.__qaGpsRequests), 0);
    assert.equal(
      calls.filter(
        (m) =>
          m.action === "location.current" ||
          m.action === "guidance.preview.live",
      ).length,
      0,
    );
    assert.deepEqual(errors, []);
    console.log(
      "React selected route -> REPLAY prepare/open PASS; GPS requests=0 (native bridge double, synthetic input).",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

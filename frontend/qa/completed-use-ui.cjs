const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// Exercise completed-use reporting in the compatible non-member preview build.
// The member build uses member navigation and cannot claim this preview reward.
// This fixture uses the real WebView adapter with a synthetic bridge.
function nativeFixture(scenario) {
  const search = "12345678-1111-2222-3333-444444444444";
  const route = "selected";
  const token = "selected-guidance";
  const points = [
    { latitude: 37, longitude: 127 },
    { latitude: 37.01, longitude: 127 },
  ];
  const test = (window.__completedUse = { claims: [], granted: false });
  let mode = "NONE",
    sequence = 0;
  const before = {
    xp: 85,
    level: 1,
    avatar_stage: "새싹",
    completed_sessions: 4,
    achievements: ["첫 이용 완료"],
    notice: "합성 성장 기록",
  };
  const after = {
    ...before,
    xp: 105,
    level: 2,
    avatar_stage: "입문",
    completed_sessions: 5,
  };
  const snapshot = () => ({
    token,
    search_id: search,
    route_id: route,
    route_version: 1,
    sequence: ++sequence,
    location_source: mode,
    state: mode === "NONE" ? "READY" : "RUNNING",
    detail: "합성 안내",
    progress: mode === "NONE" ? null : 0.4,
    remaining_geometry_m: mode === "NONE" ? null : 600,
    eta_sec: null,
    position:
      mode === "NONE" ? null : { ...points[0], heading: 0, moving: true },
    next_guide: null,
    voice: { ready: false, muted: false, status: "합성 상태" },
  });
  if (scenario === "lost-response") {
    // Accelerate only the native adapter's response deadline for this case.
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, ms, ...args) =>
      setTimer(callback, ms === 75000 ? 500 : ms, ...args);
  }
  const bridge = (window.DriveUpNative = {
    onmessage: null,
    postMessage(text) {
      const { id, action, payload } = JSON.parse(text);
      let data = {};
      if (action === "auth.status") data = { enabled: false, signed_in: false };
      if (action === "preferences")
        data = { left_turn: 2, uturn: 2, congestion: 2, max_extra_minutes: 10 };
      if (action === "history.scope")
        data = { id: "ed31c1ab-dc82-4d60-94dc-54ab71a62c32" };
      if (action === "notifications.read") data = { saved: true, level: true };
      if (action === "places") {
        const index = Number(payload.q === "시험도착");
        data = {
          mode: "REAL",
          items: [
            {
              ...points[index],
              id: "p" + index,
              name: payload.q,
              address: "합성 주소",
            },
          ],
        };
      }
      if (action === "analyze")
        data = {
          mode: "REAL",
          status: "OK",
          search_id: search,
          fastest_route_id: route,
          recommended_route_id: route,
          reason: "시험 경로",
          warnings: [],
          routes: [
            {
              id: route,
              duration_sec: 300,
              distance_m: 1000,
              left_turns: 1,
              uturns: 0,
              geometry: points,
            },
          ],
        };
      if (action === "replay.status")
        data = {
          mode: "REPLAY",
          saved_real_guidance: true,
          inline_guidance: true,
        };
      if (action === "replay.guidance.prepare")
        data = { ticket: "fixture-ticket" };
      if (action === "guidance.preview.open")
        data = {
          ...snapshot(),
          geometry: points,
          distance_m: 1000,
          duration_sec: 300,
          live_available: true,
        };
      if (
        action === "guidance.preview.live" ||
        action === "guidance.preview.replay"
      ) {
        mode = action.endsWith(".live") ? "LIVE" : "REPLAY";
        data = snapshot();
      }
      if (action === "guidance.preview.status") data = snapshot();
      // Deliberately true even for mixed replay: the UI must independently
      // exclude that case, regardless of a permissive bridge response.
      if (action === "guidance.preview.close")
        data = { closed: true, self_report_available: true };
      if (action === "growth.read") data = test.granted ? after : before;
      if (action === "growth.selfReport") {
        test.claims.push(payload);
        const duplicate = test.granted;
        test.granted = true;
        if (scenario === "lost-response" && !duplicate) return;
        data = {
          before: duplicate ? after : before,
          receipt: {
            ...after,
            awarded_xp: duplicate ? 0 : 20,
            already_completed: duplicate,
          },
        };
      }
      const reply = () =>
        bridge.onmessage({ data: JSON.stringify({ id, ok: true, data }) });
      if (action === "growth.selfReport" && scenario === "fresh")
        test.confirm = reply;
      else if (
        action === "notifications.read" &&
        scenario === "fresh" &&
        !test.lateNotice
      )
        test.lateNotice = reply;
      else queueMicrotask(reply);
    },
  });
}

(async () => {
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    for (const scenario of ["fresh", "lost-response", "mixed-replay"]) {
      const page = await browser.newPage({
        viewport: { width: 360, height: 694 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", async (r) => {
        const url = new URL(r.request().url());
        if (url.host !== "appassets.androidplatform.net") return r.abort();
        const response = await r.fetch({
          url: new URL(url.pathname + url.search, base).href,
        });
        await r.fulfill({ response });
      });
      await page.addInitScript(nativeFixture, scenario);
      await page.goto(
        "https://appassets.androidplatform.net/index.html?native=1",
      );
      const button = (name) => page.getByRole("button", { name, exact: true });
      await button("로그인 없이 시작하기").click();
      for (const [field, place] of [
        ["출발지", "시험출발"],
        ["목적지", "시험도착"],
      ]) {
        await button(field).click();
        await page.getByRole("textbox").fill(place);
        await button("검색").click();
        await page.locator("button[data-place-name]").first().click();
      }
      await page.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
      await page.getByRole("radio").first().click();
      await button("선택한 경로 확인").click();
      await button("선택 경로 REPLAY 시작").click();
      if (scenario === "mixed-replay") {
        await button("저장 안내 재생").click();
        await page.getByRole("heading", { name: "다음 안내 없음" }).waitFor();
      }
      await button("실제 위치 확인").click();
      await page
        .getByText("실제 GPS · 경로 매칭 확인", { exact: true })
        .waitFor();
      await button("안내 종료").click();
      await page
        .getByRole("heading", { name: "주행 결과", exact: true })
        .waitFor();
      assert.equal(
        await page.evaluate(() => window.__completedUse.claims.length),
        0,
      );
      const submit = button("이용 완료 직접 확인");
      if (scenario === "fresh") {
        await page.waitForFunction(() => !!window.__completedUse.lateNotice);
        await button("아바타 상세 보기").click();
        await page.getByRole("heading", { name: "아바타 상세" }).waitFor();
        await page.evaluate(() => window.__completedUse.lateNotice());
        await button("이전 화면으로").click();
        assert.equal(
          await page.locator(".trip-notification, .trip-save-status").count(),
          0,
          "A late preference response cannot revive an old notice.",
        );
      }
      if (scenario === "mixed-replay") {
        await page.getByText("+0 XP", { exact: true }).waitFor();
        assert.equal(await submit.count(), 0);
      } else {
        await submit.evaluate((b) => {
          b.click();
          b.click();
        });
        assert.equal(
          await page.evaluate(() => window.__completedUse.claims.length),
          1,
        );
        if (scenario === "lost-response") {
          await page
            .getByRole("alert")
            .filter({ hasText: "완료 기록을 확인하지 못했어요" })
            .waitFor();
          await button("완료 확인 다시 시도").click();
          await page.getByText("+0 XP", { exact: true }).waitFor();
          await page.getByText(/이미 보상을 받은 이용 기록/).waitFor();
          assert.equal(await page.getByText(/Lv\.1 → Lv\.2/).count(), 0);
        } else {
          assert(await button("완료 확인 중").isDisabled());
          await page.evaluate(() => window.__completedUse.confirm());
          await page.getByText("+20 XP", { exact: true }).waitFor();
          await page
            .getByText("Lv.1 → Lv.2 · 레벨업", { exact: true })
            .waitFor();
          await page
            .getByRole("status")
            .filter({ hasText: "아바타가 Lv. 2에 도달했어요." })
            .waitFor();
        }
        const claims = await page.evaluate(() => window.__completedUse.claims);
        assert.equal(claims.length, scenario === "fresh" ? 1 : 2);
        for (const claim of claims)
          assert.deepEqual(claim, {
            token: "selected-guidance",
            search_id: "12345678-1111-2222-3333-444444444444",
            route_id: "selected",
          });
        const result = await page.locator(".trip-result-card").allInnerTexts();
        await button("아바타 상세 보기").click();
        await page.getByText("105 XP", { exact: true }).waitFor();
        await button("이전 화면으로").click();
        assert.deepEqual(
          await page.locator(".trip-result-card").allInnerTexts(),
          result,
        );
        await button("주행 기록 보기").click();
        await page.locator(".trip-history-row").click();
        assert.deepEqual(
          await page.locator(".trip-result-card").allInnerTexts(),
          result,
        );
        assert.equal(await button("이용 완료 직접 확인").count(), 0);
        assert.equal(
          await page.locator(".trip-notification, .trip-save-status").count(),
          0,
        );
        assert.equal(
          await page.evaluate(() => window.__completedUse.claims.length),
          claims.length,
        );
        if (scenario === "fresh") {
          await page.reload();
          await button("로그인 없이 시작하기").click();
          await button("기록").click();
          await page.getByRole("tab", { name: "주행 기록" }).click();
          await page.locator(".trip-history-row").click();
          assert.deepEqual(
            await page.locator(".trip-result-card").allInnerTexts(),
            result,
          );
          assert.equal(
            await page.evaluate(() => window.__completedUse.claims.length),
            0,
          );
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS: non-member preview consent, pending double-click, +20 XP level-up, lost response and idempotent retry, mixed replay exclusion, avatar roundtrip",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

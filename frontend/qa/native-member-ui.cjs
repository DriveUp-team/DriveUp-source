// Synthetic bridge/UI checks. No account, live GPS, native SDK, or external provider.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const directory = require("../src/components/academy-directory.json");
const { selectPreference } = require("./normal-flow.cjs");
(async () => {
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5174";
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const errors = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route("**/*", async (r) => {
      const url = new URL(r.request().url());
      if (url.origin === new URL(base).origin) return r.continue();
      if (url.hostname !== "appassets.androidplatform.net") return r.abort();
      return r.fulfill({
        response: await context.request.get(base + url.pathname + url.search),
      });
    });
    await context.addInitScript(() => {
      if (location.search.includes("mute-guidance"))
        localStorage.setItem("driveup.guidance-muted.v1", "on");
      const rewardXp = new URLSearchParams(location.search).has("legacy-reward")
        ? null
        : 20;
      const qa = (window.memberQa = {
        calls: [],
        signed: /bootstrap-(expiry|delay)/.test(location.search),
        deferBootstrap: location.search.includes("bootstrap-delay"),
        bootstrapReplies: [],
        expireBootstrap: location.search.includes("bootstrap-expiry"),
        arrival: false,
        running: false,
        finished: false,
        failFinish: !location.search.includes("refresh-start"),
        revision: 0,
        routeVersion: 1,
        owner: "",
        map: false,
      });
      const preferences = () =>
        qa.savedPreferences ?? {
          left_turn: 2,
          uturn: 3,
          congestion: 2,
          max_extra_minutes: 10,
        };
      const attempt = () => ({
        id: "11111111-1111-4111-8111-111111111111",
        search_id: "search-" + qa.routeVersion,
        route_id: "route-" + qa.routeVersion,
        route_version: qa.routeVersion,
        reroute_generation: qa.routeVersion - 1,
        location_source: "LIVE",
        state: qa.finished
          ? "ARRIVAL_ESTIMATED"
          : qa.running || qa.arrival
            ? "NAVIGATING"
            : "READY",
        started_at: "2026-11-09T00:00:00Z",
        finished_at: qa.finished ? "2026-11-09T00:05:00Z" : null,
        completion_id: qa.finished
          ? "navigation-completion/11111111-1111-4111-8111-111111111111"
          : null,
        completion_kind: qa.finished ? "ARRIVAL_ESTIMATED" : null,
        route_source: "REAL",
        distance_m: 1100,
        duration_sec: 300,
        distance_kind: "PLANNED_ROUTE",
        location_evidence: "CLIENT_REPORTED",
        reward_status:
          qa.finished && rewardXp !== null ? "AWARDED" : "NOT_CONNECTED",
        awarded_xp: qa.finished ? rewardXp : null,
        resume_requires_location_check: !qa.finished,
      });
      const state = () => ({
        owner: qa.owner,
        search_id: "search-" + qa.routeVersion,
        route_id: "route-" + qa.routeVersion,
        route_version: qa.routeVersion,
        revision: ++qa.revision,
        source: qa.running || qa.arrival || qa.mismatch ? "LIVE" : "NONE",
        state: qa.mismatch
          ? "FAILED"
          : qa.deviated ? "REROUTE_REQUIRED" : qa.arrival
            ? "ARRIVAL_ESTIMATED"
            : qa.running
              ? "RUNNING"
              : "READY",
        detail: qa.arrival ? "도착 추정 · 명시적 종료 대기" : "합성 안내 시험",
        match: qa.arrival ? "STOPPED" : qa.running ? "MATCHED" : "STOPPED",
        precise_permission: true,
        gps_enabled: true,
        location_settings_supported: true,
        location_issue: qa.mismatch ? "START_MISMATCH" : "NONE",
        location_recovery: qa.mismatch ? "RESTART" : "NONE",
        map_ready: qa.map,
        next:
          qa.running && !qa.arrival && !qa.deviated
            ? qa.guide ?? { id: "g", text: "합성 우회전 안내", distance_m: 100 }
            : null,
        remaining_geometry_m: qa.running && !qa.arrival && !qa.deviated ? 500 : null,
        remaining_saved_sec: qa.running && !qa.arrival && !qa.deviated ? (qa.routeVersion > 1 ? 460 : 100) : null,
        voice: { ready: true, muted: false, status: "합성 음성" },
        voice_events: 0,
        cleanup_pending: false,
        background_supported: true,
        background_active: false,
        background_rerouting: false,
        reroute_retry_after_ms: qa.deviated ? (qa.retryMs ?? 0) : null,
        current_road: qa.running ? "시청로" : null,
        speed_limit_kmh: qa.running ? 50 : null,
        overspeed: qa.overspeed === true,
        current_speed_kmh: qa.running ? (qa.speedKmh ?? 36) : null,
        speed_valid_until_ms: qa.running ? (qa.speedValidUntil ?? Date.now() + 4000) : null,
        completion_kind: qa.arrival ? "ARRIVAL_ESTIMATE" : null,
      });
      const bridge = (window.DriveUpNative = {
        onmessage: null,
        postMessage(text) {
          const m = JSON.parse(text);
          qa.calls.push(m);
          let data = {},
            ok = true;
          if (m.action === "auth.status")
            data = {
              enabled: true,
              signed_in: qa.signed,
              history_scope: "synthetic-history",
            };
          else if (m.action === "auth.begin") {
            qa.signed = true;
            data = {
              enabled: true,
              signed_in: true,
              history_scope: "synthetic-history",
            };
          } else if (m.action === "auth.signOut") {
            qa.signed = false;
            data = { enabled: true, signed_in: false };
          } else if (m.action === "auth.continue") {
            if (qa.expireBootstrap) {
              qa.expireBootstrap = false;
              qa.signed = false;
              window.dispatchEvent(new Event("driveup-auth-expired"));
              ok = false;
            } else data = { ready: true };
          } else if (m.action === "navigation.account.sync")
            data = { revision: m.payload.revision };
          else if (m.action === "notifications.read")
            data = {
              saved: !location.search.includes("mute-trip-save"),
              level: true,
            };
          else if (m.action === "status") data = { member_navigation: true };
          else if (m.action === "preferences.write") {
            qa.savedPreferences = m.payload;
            data = qa.savedPreferences;
          } else if (m.action === "preferences") data = preferences();
          else if (m.action === "onboarding.read")
            data = { status: "finished", preferences: preferences() };
          else if (m.action === "growth.read") {
            ok = false;
          } else if (m.action === "member.active") data = { attempt: null };
          else if (m.action === "member.get") data = attempt();
          else if (m.action === "member.history")
            data = { items: qa.finished ? [attempt()] : [], next_cursor: null };
          else if (m.action === "navigation.prepare") {
            qa.owner = m.payload.owner;
            data = {
              ...state(),
              geometry: [
                { latitude: 37, longitude: 127 },
                { latitude: 37.01, longitude: 127 },
              ],
              distance_m: 1100,
              duration_sec: 300,
              received_at: "2026-11-09T00:00:00Z",
              member_attempt: attempt(),
            };
          } else if (m.action === "map.routes") {
            qa.map = true;
            data = { accepted: true };
          } else if (m.action === "map.layout" || m.action === "map.academies") data = { accepted: true };
          else if (m.action === "navigation.start") {
            if (m.payload.source !== "LIVE")
              throw Error("Synthetic source cannot be submitted as LIVE");
            qa.mismatch = location.search.includes("start-mismatch");
            qa.running = !qa.mismatch;
            data = state();
          } else if (m.action === "navigation.currentAddress") {
            if (!m.payload.owner || m.payload.route_version !== qa.routeVersion || "latitude" in m.payload)
              throw Error("Expected a current native route identity");
            data = { road_name: "시청로", road_address: "경기 안성시 시청로 25", locality: "안성시 봉산동" };
          } else if (m.action === "navigation.reroute" || m.action === "navigation.sync") {
            if (m.action === "navigation.reroute") {
              qa.routeVersion++;
              qa.running = false;
              qa.deviated = false;
            }
            data = {
              ...state(),
              request_id: m.payload.request_id,
              base_search_id: m.payload.search_id,
              base_route_id: m.payload.route_id,
              base_route_version: m.payload.route_version,
              geometry: [
                { latitude: 37.004, longitude: 127 },
                { latitude: 37.01, longitude: 127 },
              ],
              distance_m: 700,
              duration_sec: 200,
              received_at: "2026-11-09T00:00:00Z",
            };
            if (m.action === "navigation.reroute") ok = false; // The native route changed before the bridge reply was lost.
          } else if (m.action === "navigation.status") data = state();
          else if (m.action === "navigation.finish") {
            qa.finished = true;
            qa.running = false;
            if (qa.failFinish) {
              qa.failFinish = false;
              ok = false;
            } else data = { closed: true, attempt: attempt() };
          } else if (m.action === "navigation.close") data = { closed: true };
          else if (m.action.startsWith("navigation.")) data = state();
          if (m.action === "auth.status" && qa.deferBootstrap) {
            qa.bootstrapReplies.push(() =>
              bridge.onmessage?.({
                data: JSON.stringify({ id: m.id, ok: true, data }),
              }),
            );
            return;
          }
          if (m.action === "qa.delayed401") {
            qa.deferred401 = () =>
              bridge.onmessage?.({
                data: JSON.stringify({
                  id: m.id,
                  ok: false,
                  status: 401,
                  error: "synthetic stale unauthorized",
                }),
              });
            return;
          }
          const reply = () =>
            bridge.onmessage?.({
              data: JSON.stringify({
                id: m.id,
                ok,
                data,
                error: ok ? undefined : "합성 응답 유실",
              }),
            });
          if (
            qa.holdRecords &&
            ["growth.read", "member.history"].includes(m.action)
          ) {
            (qa.recordReplies[m.action] ??= []).push(reply);
            return;
          }
          if (m.action === "navigation.finish" && !ok) {
            qa.releaseFailedFinish = reply;
            return;
          }
          setTimeout(reply, 0);
        },
      });
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const url =
      "https://appassets.androidplatform.net/qa/native-member-fixture.html?native=1";
    await page.goto(url + "&auto-start=1&mute-guidance=1");
    await page.getByText("합성 우회전 안내", { exact: true }).waitFor();
    const guidance = page.locator(".versioned-guidance");
    const guidanceMap = await page.evaluate(
      () =>
        memberQa.calls.find((call) => call.action === "map.routes")?.payload,
    );
    assert.equal(guidanceMap?.origin, null);
    assert.notEqual(guidanceMap?.destination, null);
    assert.equal(
      await guidance.locator(".versioned-turn-distance").textContent(),
      "100m",
    );
    const footer = guidance.locator(".live-guidance-footer-copy");
    await footer.getByText("도착", { exact: true }).waitFor();
    assert.deepEqual(await footer.locator("dd").allTextContents(), ["2분", "500m"]);
    await guidance.getByLabel("도로 제한속도 50km/h").waitFor();
    await guidance.getByLabel("현재 속도 36km/h").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const cdp = await context.newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    for (const selector of [".versioned-turn-distance", ".versioned-guidance h2", ".versioned-finish", ".live-speed-current strong"]) {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      assert.ok(fonts.length && fonts.every((font) => font.isCustomFont && /Pretendard/i.test(font.familyName)), JSON.stringify({ selector, fonts }));
    }
    await cdp.detach();
    assert.equal(await page.locator(".live-speed-instruments").evaluate((meter) => {
      const rect = meter.getBoundingClientRect();
      const footer = meter.parentElement.getBoundingClientRect();
      return rect.right <= footer.right && rect.bottom <= footer.top && rect.top > 0 &&
        getComputedStyle(meter).pointerEvents === "none";
    }), true);
    await page.evaluate(() => { memberQa.overspeed = true; memberQa.speedKmh = 62; });
    await guidance.getByLabel("현재 속도 62km/h, 제한속도 초과").waitFor();
    await guidance.getByText("초과", { exact: true }).waitFor();
    await page.evaluate(() => { memberQa.overspeed = false; memberQa.speedKmh = 0; });
    await guidance.getByLabel("현재 속도 0km/h").waitFor();
    await page.evaluate(() => { memberQa.speedValidUntil = Date.now() + 1400; });
    await guidance.getByLabel("현재 속도 정보 없음").waitFor();
    await guidance.getByLabel("도로 제한속도 정보 없음").waitFor();
    await page.evaluate(() => { delete memberQa.speedValidUntil; });
    assert.equal(await guidance.getByRole("button", { name: "안내 중지", exact: true }).count(), 0);
    await guidance.locator(".live-guidance-footer-copy").getByText("경기 안성시 시청로 25 부근").waitFor();
    assert.deepEqual(await footer.locator("dd").allTextContents(), ["2분", "500m"]);
    await page.evaluate(() => {
      const owner = document.querySelector("[data-native-guidance]").dataset
        .nativeGuidance;
      window.dispatchEvent(
        new CustomEvent("driveup-navigation-heading", {
          detail: { owner, heading: 315, compass: true },
        }),
      );
    });

    for (const [type, text, icon, action, meters] of [
      [81, "독립기념관IC 방면으로 회전교차로에서 12시 방향", "roundabout", "회전교차로에서 12시 방향", 62],
      [29, "12시 방향", "straight", "직진", 5800],
      [84, "톨게이트 진입", "toll", "톨게이트 진입", 33],
      [9, "북천안 아산 방면으로 오른쪽에 고속도로 출구", "bearRight", "오른쪽 고속도로 출구", 681],
      [101, "목적지", "flag", "목적지", 21],
    ]) {
      await page.evaluate((data) => { memberQa.guide = data; }, { id: "g", text, type, distance_m: meters, destination_distance_m: 38.4 });
      const banner = guidance.getByRole("region", { name: "현재 안내 상태" });
      await banner.locator(`[data-maneuver="${icon}"]`).waitFor();
      await banner.getByRole("heading", { name: action, exact: true }).waitFor();
      if (type === 101) {
        await banner.getByText("39m", { exact: true }).waitFor();
        await banner.getByText("직선거리", { exact: true }).waitFor();
      }
      if (process.env.DRIVEUP_QA_BANNER_DIR) {
        await fs.mkdir(process.env.DRIVEUP_QA_BANNER_DIR, { recursive: true });
        await banner.screenshot({ path: path.join(process.env.DRIVEUP_QA_BANNER_DIR, `banner-${icon}.png`) });
      }
    }
    await page.evaluate(() => { delete memberQa.guide; });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () =>
        document.querySelector(".versioned-guidance").dataset.night ===
          "true" &&
        memberQa.calls.some(
          (call) => call.action === "map.layout" && call.payload.night === true,
        ),
    );
    assert.notEqual(await footer.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    assert.notEqual(await guidance.locator(".live-speed-instruments").evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "no-preference" });
    const automatic = await page.evaluate(() =>
      memberQa.calls.filter((call) => call.action === "navigation.start"),
    );
    assert.equal(automatic.length, 1);
    assert.equal(automatic[0].payload.muted, true);
    await page.goto(url + "&auto-start=1&start-mismatch=1");
    const mismatch = page.getByRole("dialog", {
      name: "출발지와 현재 위치가 다릅니다",
    });
    await mismatch.waitFor();
    assert.equal(await mismatch.locator("p").count(), 0);
    await mismatch.getByRole("button", { name: "확인", exact: true }).click();
    await mismatch.waitFor({ state: "detached" });
    console.log(
      "PASS automatic start, saved mute and concise start-mismatch dialog",
    );
    await page.goto(url + "&auto-start=1");
    await page.getByText("합성 우회전 안내", { exact: true }).waitFor();
    await page.evaluate(() => { memberQa.retryMs = 1000; memberQa.deviated = true; });
    await guidance.locator(".guidance-reconnect").getByText("새 경로를 찾고 있어요").waitFor();
    await footer.getByText("직전 시간", { exact: true }).waitFor();
    assert.equal(await guidance.locator(".versioned-turn-distance").count(), 0);
    for (const name of ["새 위치로 재탐색", "안내 다시 시작", "선택 경로 다시 확인"])
      assert.equal(await guidance.getByRole("button", { name, exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => memberQa.calls.filter(c => c.action === "navigation.reroute").length), 0);
    await guidance.getByLabel("현재 속도 36km/h").waitFor();
    await guidance.getByLabel("도로 제한속도 정보 없음").waitFor();
    await page.evaluate(() => { memberQa.retryMs = 0; });
    await page.waitForFunction(() => document.querySelector("[data-route-version='2']"));
    await page.getByText("합성 우회전 안내", { exact: true }).waitFor();
    await guidance.getByText("경로가 바뀌었어요 · 약 6분 더 걸려요", { exact: true }).waitFor();
    const rerouteCalls = await page.evaluate(() => memberQa.calls.map((call) => call.action));
    assert.equal(rerouteCalls.filter((action) => action === "navigation.reroute").length, 1);
    assert.equal(rerouteCalls.filter((action) => action === "navigation.finish").length, 0);
    assert.equal(rerouteCalls.filter((action) => action === "navigation.close").length, 0);
    assert.equal(rerouteCalls.filter((action) => action === "navigation.start").length, 2);
    console.log("PASS reroute reconnects to the new version after a lost bridge reply without ending the trip");
    if (process.env.DRIVEUP_GUIDANCE_ONLY === "true") {
      await page.evaluate(() => {
        memberQa.failFinish = false;
        memberQa.arrival = true;
      });
      await page.waitForFunction(() => memberQa.finished);
      await page.getByRole("heading", { name: "주행 완료", exact: true }).waitFor();
      assert(!await page.getByText("목적지 부근에서 안내를 마쳤어요.", {exact: true}).count());
      assert.equal(await page.evaluate(() => memberQa.calls.filter(
        (call) => call.action === "navigation.finish",
      ).length), 1);
      assert.deepEqual(errors, []);
      console.log("PASS arrival automatically saves the trip once");
      return;
    }
    await page.goto("https://appassets.androidplatform.net/?native=1");
    await page.getByRole("button", { name: "카카오로 로그인", exact: true }).click();
    const recordTab = page.getByRole("button", { name: "기록", exact: true });
    await recordTab.waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "maxTouchPoints", { value: 1 });
      localStorage.removeItem("driveup.record-refresh-hint.v1");
      memberQa.holdRecords = true;
      memberQa.recordReplies = {};
    });
    await recordTab.click();
    async function loadingPosition(label) {
      const status = page.getByRole("status").filter({ hasText: label });
      await status.waitFor();
      return status.evaluate((row) => {
        const center = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x + width / 2, y + height / 2].map(Math.round);
        };
        const spinner = row.querySelector("[aria-hidden]");
        const text = spinner.nextElementSibling;
        return [spinner, text, row.querySelector("img")].map(center);
      });
    }
    const growthLabel = "성장 기록을 불러오는 중";
    const historyLabel = "주행 기록을 불러오는 중";
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole("tab", { name: "업적", exact: true }).click();
      const growthPosition = await loadingPosition(growthLabel);
      await page.getByRole("tab", { name: "주행 기록", exact: true }).click();
      assert.deepEqual(await loadingPosition(historyLabel), growthPosition);
      await page.evaluate(() =>
        memberQa.recordReplies["growth.read"].splice(0).forEach((reply) => reply()),
      );
      await page.getByText("저장된 이용 완료 횟수를 불러오지 못했어요.").waitFor();
      assert.deepEqual(await loadingPosition(historyLabel), growthPosition);
    }
    await page.evaluate(() =>
      memberQa.recordReplies["member.history"].splice(0).forEach((reply) => reply()),
    );
    await page.getByRole("heading", { name: "아직 회원 주행 기록이 없어요" }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    console.log("PASS achievement and trip loaders retain matching spinner and mascot positions");
    await page.evaluate(() => localStorage.setItem("driveup.licenseHint.dismissed", "true"));
    await page.goto(url + "&auth=1");
    await page.getByRole("button", { name: "로그인 없이 운전학원 비교" }).click();
    const academyTab = page.getByRole("tab", { name: "운전학원 비교", exact: true });
    await academyTab.waitFor();
    assert.equal(await academyTab.getAttribute("aria-selected"), "true");
    await page.getByRole("tabpanel", { name: "운전학원 비교" })
      .getByRole("button", { name: "학원 비교 지역 · 전국", exact: true }).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "주요 메뉴" }).count(), 0);
    await page.getByRole("button", { name: /돌아가기/ }).click();
    await page
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
    const navigation = page.getByRole("navigation", { name: "주요 메뉴" });
    const licenseHint = navigation.getByRole("button", { name: "이번 실행 동안 운전면허 안내 닫기" });
    await licenseHint.click();
    await licenseHint.waitFor({ state: "detached" });
    assert.deepEqual(await navigation.getByRole("button").evaluateAll(
      (buttons) => buttons.map((button) => button.getAttribute("aria-label")),
    ), ["홈", "기록", "운전면허", "내 정보"]);
    await navigation.getByRole("button", { name: "운전면허" }).click();
    await page.getByRole("heading", { name: `학원 ${directory.schools.length}곳`, exact: true }).waitFor();
    assert.equal(await page.locator(".academy-cards li").count(), directory.schools.length);
    assert.equal(await navigation.getByRole("button", { name: "운전면허" }).getAttribute("aria-current"), "page");
    await navigation.getByRole("button", { name: "홈", exact: true }).click();
    assert.equal(await navigation.getByRole("button", { name: "홈", exact: true }).getAttribute("aria-current"), "page");
    assert.equal(await licenseHint.count(), 0);
    await page.reload();
    await page.getByRole("button", { name: "카카오로 로그인", exact: true }).click();
    await licenseHint.click();
    await licenseHint.waitFor({ state: "detached" });
    console.log("PASS signed-out academy comparison and signed-in license tab");
    assert(
      await page.evaluate(() =>
        memberQa.calls.some(
          (c) =>
            c.action === "navigation.account.sync" && c.payload.active === true,
        ),
      ),
    );
    await page.getByRole("button", { name: "내 정보", exact: true }).click();
    const logout = page.getByRole("button", { name: "로그아웃", exact: true });
    assert.equal(
      await page
        .locator(".account-menu")
        .getByRole("button", {
          name: "로그아웃",
          exact: true,
        })
        .count(),
      0,
    );
    assert(
      await logout.evaluate((button) => {
        const footer = button.closest("footer");
        const nav = document.querySelector(".app-nav");
        const bounds = button.getBoundingClientRect();
        return (
          footer &&
          nav &&
          bounds.height >= 44 &&
          Math.abs(footer.getBoundingClientRect().right - bounds.right) < 1 &&
          bounds.bottom <= nav.getBoundingClientRect().top
        );
      }),
      "logout is a separate bottom-right control above the tab bar",
    );
    const editPreferences = page.getByRole("button", {
      name: "내 운전 성향",
      exact: true,
    });
    const savePreferences = page.getByRole("button", {
      name: "내 성향 저장",
      exact: true,
    });
    const minutes = page.getByRole("spinbutton", {
      name: "100km당 추가 허용 시간(분)",
      exact: true,
    });
    await editPreferences.click();
    assert.equal(await minutes.inputValue(), "");
    await page.getByText(/기존 설정은 경로 전체 기준 10분이에요\./).waitFor();
    await selectPreference(page, "우회전 부담", "높음");
    await selectPreference(page, "복잡 안내 부담", "매우 높음");
    await savePreferences.click();
    await editPreferences.waitFor();
    const savedPreferences = () =>
      page.evaluate(() => memberQa.savedPreferences);
    const legacyPreferences = {
      left_turn: 2,
      uturn: 3,
      congestion: 2,
      max_extra_minutes: 10,
      right_turn: 3,
      complex_maneuver: 4,
    };
    assert.deepEqual(await savedPreferences(), legacyPreferences);

    await editPreferences.click();
    assert.equal(await minutes.inputValue(), "");
    await minutes.fill("12");
    await savePreferences.click();
    await editPreferences.waitFor();
    assert.deepEqual(await savedPreferences(), {
      ...legacyPreferences,
      max_extra_minutes_per_100km: 12,
    });
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("driveup.preferences.native"),
      ),
      null,
    );
    const resumeBaseline = await page.evaluate(() => ({
      statuses: memberQa.calls.filter((c) => c.action === "auth.status").length,
      continues: memberQa.calls.filter((c) => c.action === "auth.continue")
        .length,
      syncs: memberQa.calls.filter(
        (c) => c.action === "navigation.account.sync",
      ).length,
    }));
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-native-resume")),
    );
    await page.waitForFunction(
      (count) =>
        memberQa.calls.filter((c) => c.action === "auth.status").length > count,
      resumeBaseline.statuses,
    );
    await editPreferences.click();
    assert.equal(await minutes.inputValue(), "12");
    await page
      .getByRole("combobox", { name: "우회전 부담", exact: true })
      .getByText("높음", { exact: true })
      .waitFor();
    await page
      .getByRole("combobox", { name: "복잡 안내 부담", exact: true })
      .getByText("매우 높음", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    assert.deepEqual(
      await page.evaluate(() => ({
        continues: memberQa.calls.filter((c) => c.action === "auth.continue")
          .length,
        syncs: memberQa.calls.filter(
          (c) => c.action === "navigation.account.sync",
        ).length,
      })),
      { continues: resumeBaseline.continues, syncs: resumeBaseline.syncs },
    );
    await page.evaluate(() => {
      memberQa.signed = false;
      window.dispatchEvent(new Event("driveup-native-resume"));
    });
    await page
      .getByText("로그인이 만료됐어요. 다시 로그인해 주세요.")
      .waitFor();
    await page
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa-delayed-native-call")),
    );
    await page.waitForFunction(
      () => typeof memberQa.deferred401 === "function",
    );
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-auth-expired")),
    );
    await page
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
    await page.evaluate(() => {
      memberQa.deferred401();
    });
    await page.waitForFunction(
      () => document.querySelector(".screen-home") !== null,
    );
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-auth-expired")),
    );
    await page
      .getByText("로그인이 만료됐어요. 다시 로그인해 주세요.")
      .waitFor();
    assert.equal(
      await page
        .locator("body")
        .getByRole("button", { name: "내 정보", exact: true })
        .count(),
      0,
    );
    await page.goto(url + "&auth=1&bootstrap-expiry=1");
    await page
      .getByText("로그인이 만료됐어요. 다시 로그인해 주세요.")
      .waitFor();
    await page
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
    await page.goto(url + "&auth=1&bootstrap-delay=1");
    await page.waitForFunction(() => memberQa.bootstrapReplies.length > 0);
    await page.getByText("계정 확인 중", { exact: true }).waitFor();
    await page.evaluate(() => {
      memberQa.deferBootstrap = false;
      memberQa.bootstrapReplies.pop()();
    });
    await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
    await page.evaluate(() =>
      memberQa.bootstrapReplies.forEach((reply) => reply()),
    );
    await page.waitForFunction(
      () => document.querySelector(".screen-home") !== null,
    );
    assert.equal(
      await page.evaluate(
        () => memberQa.calls.filter((c) => c.action === "auth.continue").length,
      ),
      1,
    );
    assert.equal(
      await page.evaluate(
        () =>
          memberQa.calls.filter((c) => c.action === "navigation.account.sync")
            .length,
      ),
      1,
    );
    await page.goto(url);
    await page
      .getByRole("button", { name: "안내 다시 시작", exact: true })
      .click();
    await page.getByText("합성 우회전 안내", { exact: true }).waitFor();
    await page.evaluate(() => {
      memberQa.arrival = true;
    });
    await page.waitForFunction(() => !!memberQa.releaseFailedFinish);
    assert.equal(
      await page
        .getByRole("heading", { name: "주행 결과", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page.evaluate(
        () =>
          memberQa.calls.filter((c) => c.action === "navigation.finish").length,
      ),
      1,
    );
    const savingRow = page.locator(".loading-status[role=status]").filter({ hasText: "주행 기록 저장 중" });
    await savingRow.getByText("주행 기록 저장 중", { exact: true }).waitFor();
    assert.equal(await savingRow.locator("[aria-hidden], img[data-mascot=waiting]").count(), 2);
    assert.equal(
      await page.getByText("주행 기록을 저장했어요", { exact: true }).count(),
      0,
    );
    await page.waitForFunction(() => !!memberQa.releaseFailedFinish);
    await page.evaluate(() => memberQa.releaseFailedFinish());
    await page
      .getByText("주행 기록 저장을 확인하지 못했어요", { exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "안내 종료 다시 시도", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "주행 결과", exact: true })
      .waitFor();
    await page.getByText("주행 기록을 저장했어요", { exact: true }).waitFor();
    await page.getByText("저장 완료", { exact: true }).waitFor();
    await page.getByRole("button", { name: "알림 닫기", exact: true }).click();
    await page
      .getByText("주행 기록을 저장했어요", { exact: true })
      .waitFor({ state: "hidden" });
    await page.getByText("저장 완료", { exact: true }).waitFor();
    await page.locator(".trip-award-total").getByText("+20 XP", { exact: true }).waitFor();
    const finishCalls = await page.evaluate(() =>
      memberQa.calls.filter((c) => c.action === "navigation.finish"),
    );
    assert.equal(finishCalls.length, 2);
    assert.deepEqual(finishCalls[0].payload, finishCalls[1].payload);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-back", { cancelable: true })),
    );
    await page
      .getByRole("heading", { name: "주행 기록", exact: true })
      .waitFor();
    await page.getByRole("button", { name: /주행 완료.*\+20 XP/ }).click();
    await page
      .getByRole("heading", { name: "주행 결과", exact: true })
      .waitFor();
    await page.getByText("저장 완료", { exact: true }).waitFor();
    await page.locator(".trip-award-total").getByText("+20 XP", { exact: true }).waitFor();
    assert.equal(
      await page.getByText("주행 기록을 저장했어요", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    const calls = await page.evaluate(() => memberQa.calls);
    assert(
      !/access_token|refresh_token|Authorization|observed_at_ms/.test(
        JSON.stringify(calls),
      ),
    );
    assert.equal(
      calls.filter((c) => c.action === "notifications.read").length,
      1,
    );
    await page.goto(url + "&mute-trip-save=1&legacy-reward=1");
    await page
      .getByRole("button", { name: "안내 다시 시작", exact: true })
      .click();
    await page.getByText("합성 우회전 안내", { exact: true }).waitFor();
    await page.evaluate(() => {
      memberQa.failFinish = false;
      memberQa.arrival = true;
    });
    await page.getByRole("heading", { name: "주행 완료", exact: true }).waitFor();
    assert(!await page.getByText("실제 위치 안내", {exact: true}).count());
    await page.getByText("저장 완료", { exact: true }).waitFor();
    await page.getByText("지급 기록 없음", { exact: true }).waitFor();
    await page.waitForFunction(() =>
      memberQa.calls.some((c) => c.action === "notifications.read"),
    );
    assert.equal(await page.locator(".trip-save-status").count(), 0);
    assert.deepEqual(errors, []);
    const out = path.resolve(
      __dirname,
      "../../reports/native-member-ui-20261109",
    );
    await fs.mkdir(out, { recursive: true });
    await page.screenshot({
      path: path.join(out, "result.png"),
      fullPage: true,
    });
    await fs.writeFile(
      path.join(out, "result.json"),
      JSON.stringify(
        {
          passed: true,
          environment: "synthetic-native-bridge",
          checked: [
            "native-login",
            "license-hint-session-and-relaunch",
            "auth-expiry",
            "live-start-command",
            "automatic-finish",
            "finish-retry",
            "history-detail",
            "growth-reward-on-finish-and-history",
            "legacy-record-no-reward",
            "no-JS-credentials-or-GPS",
            "390px-layout",
          ],
          actualAndroidGpsTts: false,
        },
        null,
        2,
      ),
    );
    console.log("PASS native member UI/auth/finish/history (synthetic bridge)");
    await context.close();
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

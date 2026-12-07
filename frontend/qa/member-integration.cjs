// Real local FastAPI + SQLite. Only OAuth/provider configuration is synthetic.
// Never point this test at the real member server: the fixture header is mandatory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { chromium } = require("playwright");
const { selectPreference } = require("./normal-flow.cjs");

const origin = process.env.DRIVEUP_MEMBER_UI_URL || "http://127.0.0.1:5174";
const backend = "http://127.0.0.1:8032";
const token = { A: "a.b.c", B: "d.e.f" };
const user = {
  A: "11111111-1111-4111-8111-111111111111",
  B: "22222222-2222-4222-8222-222222222222",
};
const out = path.resolve(
  __dirname,
  "../../reports/member-integration-20261109",
);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(account, endpoint, body, method) {
  const response = await fetch(backend + "/api/v1" + endpoint, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      Authorization: `Bearer ${token[account]}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal(
    response.headers.get("x-driveup-test-fixture"),
    "synthetic-only",
  );
  return { status: response.status, value: await response.json() };
}

async function main() {
  const health = await fetch(backend + "/health");
  assert.equal(
    health.headers.get("x-driveup-test-fixture"),
    "synthetic-only",
    "Use the isolated UI fixture, never a member server",
  );
  for (const account of ["A", "B"]) {
    const avatar = await api(account, "/avatar");
    if (!avatar.value.avatar_kind)
      assert.equal(
        (await api(account, "/avatar", { avatar_kind: "chick" }, "PUT")).status,
        200,
      );
    const onboarding = await api(account, "/onboarding");
    if (onboarding.value.status === "required")
      assert.equal(
        (await api(account, "/onboarding", { action: "skip" }, "PUT")).status,
        200,
      );
    const active = (await api(account, "/navigation/sessions/active")).value
      .attempt;
    if (active)
      assert.equal(
        (
          await api(account, `/navigation/sessions/${active.id}/finish`, {
            route_version: active.route_version,
            outcome: "ABORTED",
          })
        ).status,
        200,
      );
  }
  const baseline = (await api("A", "/navigation/sessions?limit=100")).value
    .items.length;
  const firstAccountGrowth = await api("A", "/growth");
  const secondAccountGrowth = await api("B", "/growth");
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => {
    const callbacks = new Map();
    let last = { latitude: 37, longitude: 127, accuracy: 4, speed: null, heading: null };
    let sequence = 0;
    const signals = (window.driveupLiveTest = {
      watched: [],
      spoken: [],
      fix(coords) {
        last = coords;
        for (const success of callbacks.values())
          success({ coords, timestamp: Date.now() });
      },
    });
    navigator.geolocation.getCurrentPosition = (success) =>
      queueMicrotask(() => success({ coords: last, timestamp: Date.now() }));
    navigator.geolocation.watchPosition = (success) => {
      const id = ++sequence;
      callbacks.set(id, success);
      signals.watched = [...callbacks.keys()];
      if (last)
        queueMicrotask(() => {
          if (callbacks.has(id))
            success({ coords: last, timestamp: Date.now() });
        });
      return id;
    };
    navigator.geolocation.clearWatch = (id) => {
      callbacks.delete(id);
      signals.watched = [...callbacks.keys()];
    };
    speechSynthesis.speak = (utterance) => {
      signals.spoken.push({ text: utterance.text, lang: utterance.lang });
      queueMicrotask(() => utterance.dispatchEvent(new Event("end")));
    };
    speechSynthesis.cancel = () => {};
  });
  page.setDefaultTimeout(20000);
  const errors = [],
    calls = [];
  let account = "A",
    failHistory = false,
    loseFinishReply = false,
    lostFinish = null;
  page.on("pageerror", (error) => {
    if (
      error.message ===
        "Cannot read properties of undefined (reading 'send')" &&
      error.stack
        .split("\n")
        .slice(1)
        .every((line) => line.includes("/@vite/client:"))
    )
      return;
    errors.push(error.message);
  });
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname === "/auth-check/config")
      return route.fulfill({
        json: {
          url: "https://unit-test.supabase.co",
          publishable_key: "sb_publishable_test_only",
        },
      });
    if (url.hostname === "unit-test.supabase.co") {
      if (url.pathname.endsWith("/settings"))
        return route.fulfill({
          json: { external: { google: true, kakao: true } },
        });
      if (url.pathname.endsWith("/authorize"))
        return route.fulfill({
          contentType: "text/html",
          body: `<script>location.replace(${JSON.stringify(origin + "/auth/callback?code=synthetic-member")})</script>`,
        });
      if (url.pathname.endsWith("/token"))
        return route.fulfill({
          json: { access_token: token[account], user: { id: user[account] } },
        });
      if (url.pathname.endsWith("/logout"))
        return route.fulfill({ status: 204 });
      return route.abort();
    }
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return route.abort();
    if (url.pathname.startsWith("/account/api/")) {
      calls.push({ method: req.method(), path: url.pathname, account });
      if (
        failHistory &&
        req.method() === "GET" &&
        url.pathname === "/account/api/v1/navigation/sessions"
      ) {
        return route.abort("connectionfailed");
      }
      if (
        loseFinishReply &&
        req.method() === "POST" &&
        url.pathname.endsWith("/finish")
      ) {
        loseFinishReply = false;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        lostFinish = await response.json();
        return route.abort("connectionfailed");
      }
    }
    return route.continue();
  });
  async function login(who) {
    account = who;
    await page.goto(origin);
    await page
      .getByRole("button", { name: "Google로 로그인", exact: true })
      .click();
    await page.getByRole("button", { name: "목적지", exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
  }
  async function confirmRoute() {
    await page.getByRole("button", { name: "목적지", exact: true }).click();
    await page.getByPlaceholder("장소 이름이나 주소").fill("연습 목적지");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.locator('[data-place-name="연습 목적지"]').click();
    const pending = page.waitForResponse((response) =>
      response.ok() && new URL(response.url()).pathname.endsWith("/routes/analyze"),
    );
    await page.getByRole("button", { name: "나에게 맞는 길 찾기", exact: true }).click();
    const response = await pending;
    const analysis = await response.json();
    assert.deepEqual(response.request().postDataJSON().origin, { latitude: 37, longitude: 127 });
    assert.equal(analysis.routes.length, 2);
    const card = page.locator(".compare-card").last();
    await card.click();
    const selected = await card.locator("input").getAttribute("value");
    await page.getByRole("button", { name: "선택한 경로 확인", exact: true }).click();
    await page.getByRole("heading", { name: "선택 경로 상세", exact: true }).waitFor();
    assert.ok(analysis.routes.some((route) => route.id === selected), "the selected candidate must belong to the analysis");
    assert.notEqual(selected, analysis.fastest_route_id);
    return { search_id: analysis.search_id, route_id: selected };
  }
  async function createReplay() {
    const selection = await confirmRoute();
    assert.equal(await page.getByRole("button", { name: "가상 이동 미리보기" }).count(), 0);
    // A pre-existing replay record remains recoverable in the local development build.
    // Seed it using the isolated fixture rather than exposing replay in production.
    const seeded = await api("A", "/navigation/sessions", {
      ...selection, request_id: randomUUID(), location_source: "REPLAY",
    });
    assert.equal(seeded.status, 200);
    await login("A");
    await page.getByRole("dialog", { name: "종료하지 않은 안내가 있어요" })
      .getByRole("button", { name: "안내 확인" }).click();
    await page
      .getByRole("button", { name: "가상 재생 시작", exact: true })
      .waitFor();
    const active = (await api("A", "/navigation/sessions/active")).value
      .attempt;
    assert.equal(active.location_source, "REPLAY");
    assert.equal(active.state, "READY");
    await page
      .getByRole("button", { name: "가상 재생 시작", exact: true })
      .click();
    await page
      .getByRole("slider", { name: "재생 위치", exact: true })
      .waitFor();
    const navigating = (await api("A", "/navigation/sessions/active")).value
      .attempt;
    assert.equal(navigating.id, active.id);
    assert.equal(navigating.state, "NAVIGATING");
    assert.equal(navigating.route_version, active.route_version);
    return navigating;
  }
  async function checkLiveGuidance() {
    await login("A");
    const selection = await confirmRoute();
    const growthBefore = (await api("A", "/growth")).value;
    const startButton = page.getByRole("button", { name: "안내 시작", exact: true });
    const screen = page.getByRole("region", { name: "실시간 길안내" });
    const button = (name) => screen.getByRole("button", { name, exact: true });
    const next = screen.getByRole("region", { name: "다음 안내" });
    const locator = (suffix) =>
      page.waitForResponse(
        (response) =>
          response.ok() && new URL(response.url()).pathname.endsWith(suffix),
      );
    const position = async (latitude, longitude, accuracy = 4) => {
      await page.evaluate((coords) => window.driveupLiveTest.fix(coords), {
        latitude,
        longitude,
        accuracy,
        speed: null,
        heading: null,
      });
      await pause(100);
    };
    assert.equal(
      await page.evaluate(() => window.driveupLiveTest.watched.length),
      0,
    );
    assert.equal(
      (await api("A", "/navigation/sessions/active")).value.attempt,
      null,
    );
    await position(37, 127);
    const prepared = locator("/guidance");
    await startButton.click();
    await screen.waitFor();
    const saved = await (await prepared).json();
    assert.equal(saved.search_id, selection.search_id);
    assert.equal(saved.route_id, selection.route_id);
    const matched = locator("/matched");
    await position(37.00001, 127);
    const started = await (await matched).json();
    assert.equal(started.location_source, "LIVE");
    assert.equal(started.state, "NAVIGATING");
    await position(37.00002, 127);
    await position(37.00003, 127);
    await next.waitFor();
    const voice = await page.evaluate(() => window.driveupLiveTest.spoken);
    assert.ok(
      voice.some(
        (item) => item.lang === "ko-KR" && /합성.*회전/.test(item.text),
      ),
    );
    await position(37.00004, 127, 90);
    await screen
      .getByText("위치가 정확하지 않아요.", { exact: false })
      .waitFor();
    assert.equal(await next.count(), 0);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(await button("위치 확인 후 안내 이어가기").count(), 0);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await button("위치 확인 후 안내 이어가기").waitFor();
    assert.equal(
      await page.evaluate(() => window.driveupLiveTest.watched.length),
      0,
    );
    await page.evaluate(() => delete document.hidden);
    await position(37.0001, 127);
    const restored = locator("/guidance");
    await button("위치 확인 후 안내 이어가기").click();
    // A real GPS watch keeps delivering fixes during the reconnect throttle.
    await pause(3100);
    await position(37.00011, 127);
    await restored;
    await position(37.00012, 127);
    await position(37.00013, 127);
    await next.waitFor();

    await position(37.0002, 127.00079);
    assert.equal(
      (await api("A", "/navigation/sessions/active")).value.attempt
        .route_version,
      1,
    );
    await position(37.00021, 127.0008);
    const rerouted = locator("/reroute");
    await position(37.00022, 127.00081);
    const updated = await (await rerouted).json();
    assert.equal(updated.attempt.id, started.id);
    assert.equal(updated.attempt.route_version, 2);
    assert.equal(updated.attempt.state, "READY");
    const rematched = locator("/matched");
    const from = updated.bundle.request_snapshot.origin;
    const to = updated.bundle.request_snapshot.destination;
    const along = (t) =>
      position(
        from.latitude + (to.latitude - from.latitude) * t,
        from.longitude + (to.longitude - from.longitude) * t,
      );
    await along(0.005);
    assert.equal((await (await rematched).json()).route_version, 2);
    const finished = locator("/finish");
    for (let step = 1; step <= 20; step++) {
      await along(step / 20);
    }
    await along(0.995);
    await along(0.999);
    await finished;
    await page.getByRole("region", { name: "회원 주행 결과" }).waitFor();
    const completed = (await api("A", `/navigation/sessions/${started.id}`))
      .value;
    assert.equal(completed.state, "ARRIVAL_ESTIMATED");
    assert.equal(completed.reward_status, "NO_REWARD");
    assert.equal(completed.awarded_xp, 0);
    const growthAfter = (await api("A", "/growth")).value;
    assert.equal(growthAfter.xp, growthBefore.xp);
    assert.equal(
      growthAfter.completed_sessions - growthBefore.completed_sessions,
      1,
    );
    assert.equal(
      await page.evaluate(() => window.driveupLiveTest.watched.length),
      0,
    );
    console.log(
      "PASS: browser LIVE uses synthetic positions and Korean speech; rerouted arrival records one completion and awards no XP",
    );
  }
  try {
    await login("A");
    await page.getByRole("button", { name: "내 정보", exact: true }).click();
    await page
      .getByRole("button", { name: "내 운전 성향", exact: true })
      .click();
    await selectPreference(page, "좌회전 부담", "매우 높음");
    await page
      .getByRole("button", { name: "내 성향 저장", exact: true })
      .click();
    await page.getByRole("heading", { name: "내 정보", exact: true }).waitFor();
    assert.equal((await api("A", "/preferences")).value.left_turn, 4);
    await page.getByRole("button", { name: "홈", exact: true }).click();
    console.log(
      "PASS: provider-double login reaches real authenticated FastAPI preferences/save",
    );

    const first = await createReplay();
    await page.getByRole("slider", { name: "재생 위치", exact: true }).focus();
    await page.keyboard.press("End");
    await page.getByText("재생 위치 100%", { exact: false }).waitFor();
    assert.equal(
      (await api("A", `/navigation/sessions/${first.id}`)).value.state,
      "NAVIGATING",
    );
    assert.equal(
      await page.getByRole("region", { name: "회원 주행 결과" }).count(),
      0,
    );
    loseFinishReply = true;
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    await page
      .getByRole("button", { name: "종료 저장 다시 시도", exact: true })
      .waitFor();
    assert.equal(lostFinish.id, first.id);
    assert.equal(lostFinish.state, "REPLAY_FINISHED");
    const completion = lostFinish.completion_id;
    await page
      .getByRole("button", { name: "종료 저장 다시 시도", exact: true })
      .click();
    await page.getByRole("region", { name: "회원 주행 결과" }).waitFor();
    const finished = (await api("A", `/navigation/sessions/${first.id}`)).value;
    assert.equal(finished.completion_id, completion);
    if (finished.reward_status === "NOT_CONNECTED") {
      assert.equal(finished.awarded_xp ?? null, null);
      await page.getByText("가상 이동 보상 제외", { exact: true }).waitFor();
    } else {
      assert.equal(finished.reward_status, "NO_REWARD");
      assert.equal(finished.awarded_xp, 0);
      await page
        .getByText("가상 이동 보상 제외", { exact: true })
        .waitFor();
    }
    assert.equal(finished.distance_kind, "PLANNED_ROUTE");
    if (firstAccountGrowth.status === 200) {
      const beforeGrowth = firstAccountGrowth.value;
      const afterGrowth = await api("A", "/growth");
      const firstSearchXp = beforeGrowth.achievements.includes("첫 경로 검색")
        ? 0
        : 5;
      assert.equal(afterGrowth.status, 200);
      assert.equal(afterGrowth.value.xp, beforeGrowth.xp + firstSearchXp);
      assert.equal(
        afterGrowth.value.completed_sessions,
        beforeGrowth.completed_sessions,
      );
    }
    assert.equal(
      (await api("A", "/navigation/sessions?limit=100")).value.items.length,
      baseline + 1,
    );
    await page.screenshot({
      path: path.join(out, "member-result.png"),
      fullPage: true,
    });
    console.log(
      "PASS: real search/analyze/selection/REPLAY/matched; explicit finish; lost-success retry is idempotent, no XP",
    );

    failHistory = true;
    await page
      .getByRole("button", { name: "기록으로 돌아가기", exact: true })
      .click();
    await page.getByText("기록을 불러오지 못했어요", { exact: true }).waitFor();
    failHistory = false;
    await page.getByRole("button", { name: "다시 시도", exact: true }).click();
    await page
      .locator(".member-history-list .trip-history-row")
      .first()
      .click();
    await page.getByRole("region", { name: "회원 주행 결과" }).waitFor();
    await page
      .getByRole("button", { name: "기록으로 돌아가기", exact: true })
      .click();
    await page.getByRole("button", { name: "홈", exact: true }).click();
    const second = await createReplay();
    await page.reload();
    await page
      .getByRole("button", { name: "Google로 로그인", exact: true })
      .click();
    await page
      .getByText("종료하지 않은 안내가 있어요", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("slider", { name: "재생 위치", exact: true })
        .count(),
      0,
    );
    assert.equal(
      (await api("A", "/navigation/sessions/active")).value.attempt.id,
      second.id,
    );
    await page.getByRole("button", { name: "안내 확인", exact: true }).click();
    await page
      .getByRole("button", { name: "가상 재생 시작", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "이 안내 중단", exact: true })
      .click();
    await page.getByRole("region", { name: "회원 주행 결과" }).waitFor();
    assert.equal(
      (await api("A", `/navigation/sessions/${second.id}`)).value.state,
      "ABORTED",
    );
    assert.equal(
      (await api("A", "/navigation/sessions/active")).value.attempt,
      null,
    );
    await page.screenshot({
      path: path.join(out, "member-aborted.png"),
      fullPage: true,
    });
    console.log(
      "PASS: server history failure/retry/details; reload+login restores same active record without auto-play; explicit abort",
    );

    await checkLiveGuidance();
    await login("B");
    assert.equal(
      (await api("B", `/navigation/sessions/${first.id}`)).status,
      404,
    );
    assert.ok(
      !(await api("B", "/navigation/sessions?limit=100")).value.items.some(
        (item) => item.id === first.id || item.id === second.id,
      ),
    );
    await page.getByRole("button", { name: "기록", exact: true }).click();
    if (secondAccountGrowth.status === 200) {
      const current = await api("B", "/growth");
      assert.deepEqual(current, secondAccountGrowth);
      await page.getByRole("tab", { name: "업적", exact: true }).click();
      await page
        .locator(".driver-summary")
        .getByText(`${current.value.xp.toLocaleString()} XP`, { exact: true })
        .waitFor();
    }
    await page.getByRole("tab", { name: "주행 기록", exact: true }).click();
    await page.getByRole("region", { name: "회원 주행 기록" }).waitFor();
    await page.screenshot({
      path: path.join(out, "member-other-account.png"),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.equal(
      await page.evaluate(() =>
        [...Object.values(localStorage), ...Object.values(sessionStorage)].some(
          (value) =>
            value.includes("a.b.c") ||
            value.includes("d.e.f") ||
            value.includes("verifier"),
        ),
      ),
      false,
    );
    assert.deepEqual(errors, []);
    assert.ok(
      calls.some(
        (call) => call.path.endsWith("/matched") && call.method === "POST",
      ),
    );
    fs.writeFileSync(
      path.join(out, "result.json"),
      JSON.stringify(
        {
          passed: true,
          environment: "synthetic-provider-real-local-FastAPI-SQLite",
          apiRequests: calls.length,
          tested: [
            "authenticated preferences",
            "places and routes",
            "same-route REPLAY",
            "explicit finish",
            "finish retry idempotence",
            "history retry",
            "reload recovery",
            "account isolation",
            "mobile layout",
            "browser LIVE with synthetic positions, speech, pause and reroute",
            "rerouted LIVE arrival recorded once with zero XP",
          ],
          actualLoginGpsVoiceRoad: false,
        },
        null,
        2,
      ),
    );
    console.log(
      "PASS: second-account isolation/404, mobile layout, no credential persistence; real FastAPI/SQLite integration complete",
    );
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

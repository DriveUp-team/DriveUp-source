const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pullRecords } = require("./pull-records.cjs");
(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const out = path.resolve(__dirname, "../../reports/frontend-local-20261104");
  await fs.mkdir(out, { recursive: true });
  try {
    await context.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      if (u.hostname !== "appassets.androidplatform.net") return r.abort();
      const result = await context.request.get(base + u.pathname + u.search);
      await r.fulfill({ response: result });
    });
    await context.addInitScript(() => {
      const qa = (window.__qa = {
        calls: [],
        state: "READY",
        mode: "NONE",
        sequence: 1,
        muted: false,
        wrong: false,
        growthFail: false,
        followTicks: 0,
      });
      const setInterval = window.setInterval.bind(window);
      window.setInterval = (callback, delay, ...args) =>
        setInterval(
          delay === 100
            ? (...values) => {
                qa.followTicks++;
                callback(...values);
              }
            : callback,
          delay,
          ...args,
        );
      const snapshot = () => {
        const active = qa.state === "RUNNING";
        return {
          token: "qa-token",
          search_id: "s",
          route_id: qa.wrong ? "wrong" : "r",
          route_version: 1,
          sequence: ++qa.sequence,
          location_source: qa.mode,
          state: qa.state,
          detail: "합성 시험 상태",
          progress: active ? 0.25 : qa.state === "ENDED" ? 1 : null,
          remaining_geometry_m: active ? 800 : null,
          eta_sec: null,
          position: active
            ? { latitude: 37.002, longitude: 127, heading: 90, moving: true }
            : null,
          next_guide: active
            ? {
                id: "g",
                text: "앞 교차로에서 좌회전",
                distance_m: 140,
                type: 1,
              }
            : null,
          voice: {
            ready: qa.mode === "REPLAY",
            muted: qa.muted,
            status: "합성 음성 상태",
          },
        };
      };
      const bridge = (window.DriveUpNative = {
        onmessage: null,
        postMessage(text) {
          const request = JSON.parse(text);
          qa.calls.push(request);
          let data = {};
          const geometry = [
            { latitude: 37, longitude: 127 },
            { latitude: 37.01, longitude: 127 },
          ];
          if (request.action === "auth.status")
            data = { enabled: false, signed_in: false };
          if (request.action === "preferences")
            data = {
              left_turn: 2,
              uturn: 2,
              congestion: 2,
              max_extra_minutes: qa.changedPreferences ? 20 : 10,
            };
          if (request.action === "places")
            data = {
              mode: "REAL",
              items: [
                {
                  id: "p1",
                  name: "시험출발",
                  address: "합성 출발지",
                  ...geometry[0],
                },
                {
                  id: "p2",
                  name: "시험도착",
                  address: "합성 도착지",
                  ...geometry[1],
                },
              ].filter((p) => p.name.includes(request.payload.q)),
            };
          if (request.action === "analyze")
            data = {
              mode: "REAL",
              status: "OK",
              search_id: "s",
              fastest_route_id: "r",
              recommended_route_id: "r",
              reason: "합성 시험",
              warnings: [],
              routes: [
                {
                  id: "r",
                  duration_sec: 300,
                  distance_m: 1100,
                  left_turns: 1,
                  uturns: 0,
                  geometry,
                },
              ],
            };
          if (request.action === "replay.status")
            data = {
              mode: "REPLAY",
              saved_real_guidance: true,
              inline_guidance: true,
            };
          if (request.action === "replay.guidance.prepare")
            data = { ticket: "qa-ticket" };
          if (
            request.action === "location.begin" ||
            request.action === "location.permission"
          ) {
            const allowed =
              request.action === "location.permission" || !qa.promptForOrigin;
            data = {
              request_id: request.payload.request_id,
              supported: true,
              precise_permission: allowed,
              permission_state: allowed ? "PRECISE" : "DENIED",
              gps_enabled: true,
              cleanup_pending: false,
            };
          }
          if (request.action === "location.current")
            data = {
              request_id: request.payload.request_id,
              source: "LIVE",
              mocked: false,
              latitude: 37,
              longitude: 127,
              accuracy_m: 12,
              age_ms: 0,
              captured_at_ms: Date.now(),
            };
          if (request.action === "map.routes") data = { accepted: true };
          if (request.action === "growth.read")
            data = {
              xp: 120,
              level: 2,
              avatar_stage: "입문",
              completed_sessions: 3,
              achievements: ["첫 이용 완료"],
              notice: "합성 성장 조회 · 실제 보상 없음",
            };
          if (request.action.startsWith("guidance.preview.")) {
            const action = request.action.split(".").pop();
            if (action === "replay" || action === "live") {
              qa.state = "RUNNING";
              qa.mode = action === "live" ? "LIVE" : "REPLAY";
            }
            if (action === "pause") qa.state = "PAUSED";
            if (action === "mute") qa.muted = request.payload.muted;
            data = action === "close" ? { closed: true } : snapshot();
            if (action === "open")
              data = {
                ...snapshot(),
                geometry,
                distance_m: 1100,
                duration_sec: 300,
                live_available: true,
              };
          }
          const reply = () =>
            bridge.onmessage({
              data: JSON.stringify({
                id: request.id,
                ok:
                  !(request.action === "growth.read" && qa.growthFail) &&
                  !(
                    request.action === "guidance.preview.close" && qa.closeFail
                  ),
                data,
                error: "합성 연결 실패",
              }),
            });
          if (request.action === "preferences" && qa.delayPreferences)
            qa.finishPreferences = reply;
          else if (
            request.action === "location.permission" &&
            qa.promptForOrigin
          )
            qa.finishPermission = reply;
          else if (request.action === "location.current" && qa.promptForOrigin)
            qa.finishOrigin = reply;
          else if (request.action === "guidance.preview.pause" && qa.delayPause)
            qa.finishPause = reply;
          else if (request.action === "guidance.preview.live" && qa.delayLive)
            qa.finishLive = reply;
          else if (request.action === "guidance.preview.close" && qa.delayClose)
            qa.finishClose = reply;
          else queueMicrotask(reply);
        },
      });
    });
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => {
      if (errors.length < 3 && !errors.includes(e.stack)) errors.push(e.stack);
    });
    await page.goto(
      "https://appassets.androidplatform.net/qa/native-guidance-fixture.html?native=1",
    );
    await page
      .getByRole("heading", { name: "안내 준비 완료" })
      .waitFor()
      .catch(async (error) => {
        await page.screenshot({
          path: path.join(out, "failure.png"),
          fullPage: true,
        });
        throw new Error(
          error.message +
            "\n" +
            JSON.stringify(errors) +
            "\n" +
            (await page.locator("body").innerText()).slice(0, 1000),
        );
      });
    const idleTicks = async () => {
      const before = await page.evaluate(() => window.__qa.followTicks);
      await page.waitForTimeout(1000);
      return (await page.evaluate(() => window.__qa.followTicks)) - before;
    };
    assert.equal(await idleTicks(), 0, "idle map should have no follow ticks");
    assert.equal(
      await page.evaluate(
        () =>
          window.__qa.calls.filter((r) => r.action === "guidance.preview.close")
            .length,
      ),
      0,
      "StrictMode must not close active selection",
    );
    await page
      .getByRole("button", { name: "저장 안내 재생", exact: true })
      .click();
    await page.getByRole("heading", { name: "앞 교차로에서 좌회전" }).waitFor();
    // Heading-up keeps the mascot facing forward throughout the map's
    // smoothed turn, not only once the camera has caught up with the position.
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "↑ 진행 방향", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    await page.waitForFunction(() => {
      const follow = window.__qa.calls
        .filter((r) => r.action === "map.follow")
        .at(-1)?.payload;
      return (
        follow?.headingUp === true && follow.heading > 0 && follow.heading < 89
      );
    });
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
      "the mascot faces forward while the camera rotates toward 90 degrees",
    );
    await page.waitForFunction(() => {
      const follow = window.__qa.calls
        .filter((r) => r.action === "map.follow")
        .at(-1)?.payload;
      return follow?.headingUp === true && Math.abs(follow.heading - 90) < 0.25;
    });
    await page
      .getByRole("button", { name: "↑ 진행 방향", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        window.__qa.calls.filter((r) => r.action === "map.follow").at(-1)
          ?.payload.headingUp === false,
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "2",
      "north-up shows the actual eastbound heading",
    );
    await page
      .getByRole("button", { name: "N 북쪽 고정", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        window.__qa.calls.filter((r) => r.action === "map.follow").at(-1)
          ?.payload.headingUp === true,
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-direction"),
      "0",
    );
    await page
      .getByText("차로 정보가 없어요. 다음 회전 안내를 확인해 주세요.")
      .waitFor();
    for (const [width, height] of [
      [390, 844],
      [320, 640],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page
        .getByRole("button", { name: "중지", exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(out, "native-guidance-" + width + ".png"),
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.__qa.delayLive = true;
      window.__qa.delayPause = true;
    });
    await page
      .getByRole("button", { name: "실제 위치 확인", exact: true })
      .click();
    assert.equal(
      await page.getByRole("heading", { name: "앞 교차로에서 좌회전" }).count(),
      0,
    );
    assert(
      await page.getByRole("button", { name: "중지", exact: true }).isEnabled(),
    );
    const pausesBeforeStop = await page.evaluate(
      () =>
        window.__qa.calls.filter((r) => r.action === "guidance.preview.pause")
          .length,
    );
    await page.getByRole("button", { name: "중지", exact: true }).click();
    await page.waitForFunction(
      () => typeof window.__qa.finishPause === "function",
    );
    await page
      .getByRole("heading", { name: "위치·음성 중지", exact: true })
      .waitFor();
    assert.equal(await idleTicks(), 0, "paused map should stop the follow timer");
    await page.evaluate(() => {
      window.__qa.finishLive();
      delete window.__qa.finishLive;
    });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert(
      await page
        .getByRole("button", { name: "중지", exact: true })
        .isDisabled(),
      "aborted LIVE cleanup must not unlock an in-flight stop",
    );
    assert(
      await page
        .getByRole("button", { name: "실제 위치 확인", exact: true })
        .isDisabled(),
    );
    assert.equal(
      await page
        .getByRole("heading", { name: "위치·음성 중지", exact: true })
        .count(),
      1,
    );
    assert.equal(await page.locator(".chick-marker").count(), 0);
    assert.equal(
      await page.evaluate(
        () =>
          window.__qa.calls.filter((r) => r.action === "guidance.preview.pause")
            .length,
      ),
      pausesBeforeStop + 1,
    );
    await page.evaluate(() => {
      window.__qa.delayPause = false;
      window.__qa.finishPause();
      delete window.__qa.finishPause;
    });
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].find(
          (button) => button.textContent === "실제 위치 확인",
        )?.disabled,
    );
    await page
      .getByRole("button", { name: "실제 위치 확인", exact: true })
      .click();
    await page.waitForFunction(
      () => typeof window.__qa.finishLive === "function",
    );
    await page.evaluate(() => {
      window.dispatchEvent(new Event("driveup-native-pause"));
      window.__qa.finishLive();
      window.__qa.delayLive = false;
    });
    await page.getByRole("heading", { name: "안내 연결 확인 필요" }).waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "앞 교차로에서 좌회전" }).count(),
      0,
    );
    await page
      .getByRole("button", { name: "실제 위치 확인", exact: true })
      .click();
    await page
      .getByText("실제 GPS · 경로 매칭 확인", { exact: true })
      .waitFor();
    await page.evaluate(() => {
      window.__qa.state = "UNCERTAIN";
    });
    await page.getByRole("heading", { name: "위치 확인 중" }).waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "앞 교차로에서 좌회전" }).count(),
      0,
    );
    assert.equal(await page.locator(".lane-preparation").count(), 0);
    await page.evaluate(() => {
      window.__qa.wrong = true;
    });
    await page.getByRole("heading", { name: "안내 연결 확인 필요" }).waitFor();
    await page.getByRole("button", { name: "경로 비교로 돌아가기" }).click();
    await page.getByRole("heading", { name: "QA 화면 닫힘" }).waitFor();
    await page.waitForTimeout(100);
    assert.ok(
      await page.evaluate(() =>
        window.__qa.calls.some((r) => r.action === "guidance.preview.close"),
      ),
    );
    await page.goto(
      "https://appassets.androidplatform.net/qa/native-guidance-fixture.html?native=1",
    );
    await page
      .getByRole("button", { name: "저장 안내 재생", exact: true })
      .click();
    await page.getByRole("heading", { name: "앞 교차로에서 좌회전" }).waitFor();
    await page.evaluate(() => {
      window.__qa.state = "ENDED";
    });
    await page
      .getByRole("heading", { name: "재생 경로 끝에 도착했어요" })
      .waitFor();
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "false",
    );
    assert.equal(await page.getByLabel("종료 결과").count(), 0);
    // Switching from a replay to a real fix does not turn this into a new rewardable trip.
    await page
      .getByRole("button", { name: "실제 위치 확인", exact: true })
      .click();
    await page
      .getByText("실제 GPS · 경로 매칭 확인", { exact: true })
      .waitFor();
    await page.evaluate(() => {
      window.__qa.closeFail = true;
    });
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    await page
      .getByRole("alert")
      .filter({ hasText: "안내 종료를 확인하지 못했어요" })
      .waitFor();
    assert.equal(await page.getByLabel("종료 결과").count(), 0);
    await page.evaluate(() => {
      window.__qa.closeFail = false;
      window.__qa.delayClose = true;
    });
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    assert(await page.getByRole("button", { name: "종료 중…" }).isDisabled());
    assert.equal(await page.getByLabel("종료 결과").count(), 0);
    await page.evaluate(() => window.__qa.finishClose());
    const finishOutput = page.getByLabel("종료 결과");
    await finishOutput.waitFor();
    const finish = JSON.parse(await finishOutput.innerText());
    assert.equal(finish.locationSource, "LIVE");
    assert.equal(finish.usedReplay, true);
    assert.equal(finish.replayEndReached, false);
    assert.equal(finish.progress, 0.25);
    assert.equal(
      await page.evaluate(
        () =>
          window.__qa.calls.filter((x) => x.action === "guidance.preview.close")
            .length,
      ),
      2,
    );
    await page.goto(
      "https://appassets.androidplatform.net/qa/native-guidance-fixture.html?native=1&growth=1",
    );
    await page.getByText("120 XP", { exact: true }).waitFor();
    await page.getByText("첫 이용 완료", { exact: true }).waitFor();
    await page.evaluate(() => {
      window.__qa.growthFail = true;
    });
    assert.equal(
      await page
        .getByRole("button", { name: "다시 불러오기", exact: true })
        .count(),
      0,
    );
    assert(await pullRecords(page.locator(".record-pull-refresh")));
    await page
      .getByText("성장 기록을 확인하지 못했어요", { exact: true })
      .waitFor();
    assert.equal(await page.getByText("120 XP", { exact: true }).count(), 0);
    await page.goto(
      "https://appassets.androidplatform.net/index.html?native=1",
    );
    await page
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    // Android routes every touch inside map.layout to the native map. Verify
    // the bridge rectangle excludes the web controls, not just their visuals.
    async function checkHomeMapBounds(label) {
      await page
        .waitForFunction(
          () => {
            const slot = document.querySelector(
              ".native-home .native-map-slot",
            );
            const bounds = window.__qa.calls
              .filter((r) => r.action === "map.layout" && r.payload.backdrop)
              .at(-1)?.payload;
            if (!slot || !bounds?.visible || !Array.isArray(bounds.blocked))
              return false;
            const rect = slot.getBoundingClientRect();
            const protectedControls = [
              ".home-top",
              ".home-notices",
              ".home-bottom",
              ".app-nav",
            ].every((selector) => {
              const control = document
                .querySelector(selector)
                ?.getBoundingClientRect();
              if (!control) return false;
              const left = Math.max(control.left, bounds.x);
              const top = Math.max(control.top, bounds.y);
              const right = Math.min(control.right, bounds.x + bounds.width);
              const bottom = Math.min(control.bottom, bounds.y + bounds.height);
              if (left >= right || top >= bottom) return true;
              return bounds.blocked.some(
                (blocked) =>
                  blocked.x <= left &&
                  blocked.y <= top &&
                  blocked.x + blocked.width >= right &&
                  blocked.y + blocked.height >= bottom,
              );
            });
            return (
              protectedControls &&
              Math.abs(rect.x - bounds.x) < 1 &&
              Math.abs(rect.y - bounds.y) < 1 &&
              Math.abs(rect.width - bounds.width) < 1 &&
              Math.abs(rect.height - bounds.height) < 1
            );
          },
          null,
          { timeout: 5000 },
        )
        .catch(async (error) => {
          console.error(
            label,
            await page.evaluate(() => ({
              bounds: window.__qa.calls
                .filter((r) => r.action === "map.layout")
                .at(-1)?.payload,
              slot: document
                .querySelector(".native-home .native-map-slot")
                ?.getBoundingClientRect()
                .toJSON(),
              page: document.body.innerText.slice(0, 600),
            })),
          );
          throw error;
        });
      const result = await page.evaluate(() => {
        const bounds = window.__qa.calls
          .filter((r) => r.action === "map.layout" && r.payload.backdrop)
          .at(-1).payload;
        return { bounds, width: innerWidth, height: innerHeight };
      });
      assert.ok(
        result.bounds.height >= 60,
        `${label}: native map minimum height`,
      );
      assert.ok(result.bounds.x >= 0 && result.bounds.y >= 0);
      assert.ok(result.bounds.x + result.bounds.width <= result.width);
      assert.ok(result.bounds.y + result.bounds.height <= result.height);
    }
    for (const [width, height] of [
      [320, 640],
      [390, 844],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height });
      await checkHomeMapBounds(`${width}x${height} home`);
      await page.getByText("출발 · 현재 위치", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: /현재 위치 사용/ }).count(), 0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const findRoute = page.getByRole("button", { name: "나에게 맞는 길 찾기", exact: true });
    assert.equal(await idleTicks(), 0, "home map should have no follow ticks");
    assert.ok(await findRoute.isDisabled());
    await page.getByRole("button", { name: "목적지", exact: true }).click();
    await page.getByRole("textbox").fill("시험도착");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.locator('button[data-place-name="시험도착"]').click();
    await page.evaluate(() => {
      const qa = window.__qa;
      qa.promptForOrigin = true;
      qa.originStartIndex = qa.calls.length;
    });
    const originRequests = () =>
      page.evaluate(() =>
        window.__qa.calls
          .slice(window.__qa.originStartIndex)
          .map((request) => request.action)
          .filter((action) => action.startsWith("location.")),
      );
    const acquiring = page.getByText("현재 기기의 위치를 확인하고 있어요.", {
      exact: true,
    });
    const permissionDialog = page.getByRole("dialog", {
      name: "현재 위치를 사용해도 될까요?",
    });
    await findRoute.click();
    await permissionDialog.waitFor();
    await page.getByText("위치 권한 선택을 기다리고 있어요.").waitFor();
    assert.equal(await acquiring.count(), 0);
    assert.deepEqual(await originRequests(), ["location.begin"]);
    await permissionDialog.getByRole("button", { name: "나중에" }).click();
    await permissionDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await originRequests(), [
      "location.begin",
      "location.cancel",
    ]);

    await page.evaluate(() => {
      window.__qa.originStartIndex = window.__qa.calls.length;
    });
    await findRoute.click();
    await permissionDialog.getByRole("button", { name: "계속" }).click();
    await page.getByText("기기에서 위치 권한을 선택해 주세요.").waitFor();
    await page.waitForFunction(() => window.__qa.finishPermission);
    assert.equal(await acquiring.count(), 0);
    assert.deepEqual(await originRequests(), [
      "location.begin",
      "location.permission",
    ]);
    await page.evaluate(() => window.__qa.finishPermission());
    await acquiring.waitFor();
    await page.waitForFunction(() => window.__qa.finishOrigin);
    assert.deepEqual(await originRequests(), [
      "location.begin",
      "location.permission",
      "location.current",
    ]);
    await page.evaluate(() => {
      window.__qa.promptForOrigin = false;
      window.__qa.finishOrigin();
    });
    const card = page.locator(".compare-card").first();
    await card.waitFor();
    const submitted = await page.evaluate(() =>
      window.__qa.calls.filter(({ action }) => action === "analyze").map(({ payload }) => payload),
    );
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0].origin, { latitude: 37, longitude: 127 });
    assert.deepEqual(submitted[0].destination, { latitude: 37.01, longitude: 127 });
    const confirm = page.getByRole("button", { name: "선택한 경로 확인", exact: true });
    await card.click();
    await confirm.click();
    const detail = page.getByRole("heading", { name: "선택 경로 상세", exact: true });
    await detail.waitFor();
    await page.getByRole("button", { name: "이전 화면으로", exact: true }).click();
    assert.ok(await card.getByRole("radio").isChecked());
    await confirm.click();
    await detail.waitFor();
    // This fixture supplies the older guest bridge, which cannot start member navigation.
    assert.ok(await page.getByRole("button", { name: "안내 시작", exact: true }).isDisabled());
    assert.equal(await page.getByRole("button", { name: /REPLAY 시작/ }).count(), 0);
    await page.evaluate(() => {
      window.__qa.delayPreferences = true;
      window.dispatchEvent(new Event("driveup-native-resume"));
    });
    await page.waitForFunction(() => typeof window.__qa.finishPreferences === "function");
    assert.ok(await detail.isVisible());
    await page.evaluate(() => {
      window.__qa.delayPreferences = false;
      window.__qa.finishPreferences();
      delete window.__qa.finishPreferences;
    });
    await page.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    ));
    assert.ok(await detail.isVisible(), "unchanged preferences preserve the selected route on resume");
    assert.ok(await page.evaluate(() => !window.__qa.calls.some(
      ({ action }) => action === "replay.guidance.prepare" || action === "replay.guidance.open",
    )));
    await page.evaluate(() => {
      window.__qa.changedPreferences = true;
      window.dispatchEvent(new Event("driveup-native-resume"));
    });
    await page
      .getByText(
        "확인할 경로가 없어요. 경로 비교에서 후보를 다시 선택해 주세요.",
        { exact: true },
      )
      .waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS: native permission, destination search and route selection, isolated inline guidance, heading-up forward mascot and north-up, pending LIVE stop and late-reply suppression, same-preference resume preserves route detail, changed preferences reset selection, source labels, stale/uncertain suppression, lifecycle close, small/landscape layouts, home native touch bounds, growth reads/errors (native bridge double only)",
    );
  } finally {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

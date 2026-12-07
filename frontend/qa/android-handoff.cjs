// Physical device + actual native SDK. Saved provider response, no live route query.
const { _android } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const assertActionSurfaces = require("./assert-action-surfaces.cjs");
(async () => {
  const devices = await _android.devices();
  const device = process.env.DRIVEUP_ANDROID_SERIAL
    ? devices.find((d) => d.serial() === process.env.DRIVEUP_ANDROID_SERIAL)
    : devices.length === 1
      ? devices[0]
      : null;
  assert(device, "One connected phone or DRIVEUP_ANDROID_SERIAL is required");
  const output = path.resolve(
    process.env.DRIVEUP_ANDROID_QA_OUT ||
      path.join(__dirname, "../../data/private/android-route-verification"),
  );
  await fs.mkdir(output, { recursive: true });
  async function captureApp() {
    const assertForeground = async () => {
      const focus = (await device.shell("dumpsys window"))
        .toString()
        .split("\n")
        .find((line) => line.includes("mCurrentFocus="));
      assert(
        focus?.includes("com.driveup.app/"),
        "Keep DriveUp in the foreground during device screen capture",
      );
    };
    await assertForeground();
    const capture = await device.screenshot();
    await assertForeground();
    return capture;
  }
  try {
    const page = await (
      await device.webView({ pkg: "com.driveup.app" })
    ).page();
    await page
      .getByRole("heading", { name: "경로 비교", exact: true })
      .waitFor();
    await page.getByRole("radio").nth(1).waitFor();
    const bridge = (action) =>
      page.evaluate(
        (action) =>
          new Promise((resolve, reject) => {
            const bridge = window.DriveUpNative;
            const id = "qa-" + crypto.randomUUID();
            const previous = bridge.onmessage;
            const timer = setTimeout(() => {
              bridge.onmessage = previous;
              reject(Error("Native response timeout"));
            }, 5000);
            bridge.onmessage = (event) => {
              previous?.(event);
              const result = JSON.parse(event.data);
              if (result.id === id) {
                clearTimeout(timer);
                bridge.onmessage = previous;
                result.ok
                  ? resolve(result.data)
                  : reject(Error("Native request rejected"));
              }
            };
            bridge.postMessage(JSON.stringify({ id, action, payload: {} }));
          }),
        action,
      );
    const input = await bridge("handoff.routes");
    assert.equal(input.response.mode, "REPLAY");
    assert.equal(input.response.search_id, null);
    assert.equal(
      await page.getByRole("radio").count(),
      input.response.routes.length,
    );
    async function rendered(id) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await bridge("map.status");
        if (
          state.ready &&
          state.routeCount === input.response.routes.length &&
          state.selectedRouteId === id &&
          state.source === "REPLAY"
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw Error("Actual native SDK route rendering not confirmed");
    }
    for (let i = 0; i < input.response.routes.length; i++) {
      const route = input.response.routes[i];
      await page.locator(`[data-route-card-id="${route.id}"]`).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await rendered(route.id);
      await page.waitForTimeout(1000); // Native camera animation settles after route acknowledgement.
      assert.equal(
        await page
          .locator(`[data-route-card-id="${route.id}"]`)
          .getAttribute("aria-checked"),
        "true",
      );
      await fs.writeFile(
        path.join(output, `candidate-${i + 1}.png`),
        await captureApp(),
      );
    }
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const selected = input.response.routes.at(-1).id;
    await page
      .getByRole("button", { name: "안내 화면 미리보기", exact: true })
      .click();
    assert.equal(
      await page
        .locator("[data-route-preview-id]")
        .getAttribute("data-route-preview-id"),
      selected,
    );
    let followReady = false;
    for (let i = 0; i < 100; i++) {
      const state = await bridge("map.status");
      if (
        state.ready &&
        state.following &&
        state.routeCount === 1 &&
        state.followZoom === 18
      ) {
        followReady = true;
        break;
      }
      await page.waitForTimeout(150);
    }
    assert(
      followReady,
      "Actual map must be ready before playback verification",
    );
    await page
      .getByRole("button", { name: "가상 이동 재생", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        Number(document.querySelector("[data-progress]").dataset.progress) >
        0.01,
    );
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "true",
    );
    const firstFollow = await bridge("map.status");
    assert.equal(firstFollow.following, true);
    assert.equal(firstFollow.mapFailed, false);
    assert.equal(firstFollow.selectedRouteId, selected);
    assert.equal(firstFollow.routeCount, 1);
    const markerSize = await page.locator(".chick-sprite").boundingBox();
    assert(
      Math.abs(markerSize.width - 50) < 1 &&
        Math.abs(markerSize.height - 50) < 1,
    );
    const center = await page
      .locator("[data-testid='guidance-position']")
      .evaluate((node) => {
        const r = node.getBoundingClientRect();
        return {
          dx: Math.abs(r.x + r.width / 2 - innerWidth / 2),
          dy: Math.abs(r.y + r.height / 2 - innerHeight / 2),
        };
      });
    assert(
      center.dx < 2 && center.dy < 2,
      "Chick must remain at the viewport center",
    );
    await page.waitForTimeout(1100);
    const advancedFollow = await bridge("map.status");
    assert(advancedFollow.followSequence > firstFollow.followSequence);
    assert.equal(advancedFollow.mapFailed, false);
    await page.getByRole("button", { name: "일시정지", exact: true }).click();
    await page.waitForTimeout(750);
    const centeredCamera = await bridge("map.status");
    assert.equal(centeredCamera.followZoom, 18);
    assert(
      centeredCamera.cameraErrorM >= 0 && centeredCamera.cameraErrorM < 2,
      "SDK camera must center the replay position",
    );
    await page.getByRole("button", { name: "지도 확대", exact: true }).click();
    await page.waitForTimeout(750);
    assert.equal((await bridge("map.status")).followZoom, 19);
    const zoomedMarker = await page.locator(".chick-sprite").boundingBox();
    assert.equal(zoomedMarker.width, markerSize.width);
    assert.equal(zoomedMarker.height, markerSize.height);
    await page.getByRole("button", { name: "지도 축소", exact: true }).click();
    await page.waitForTimeout(750);
    const headingChecks = [];
    for (const progress of [5, 20, 35, 50, 65, 80, 95]) {
      await page
        .getByRole("slider", { name: "재생 위치" })
        .evaluate((node, value) => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          ).set.call(node, String(value));
          node.dispatchEvent(new Event("input", { bubbles: true }));
          node.dispatchEvent(new Event("change", { bubbles: true }));
        }, progress);
      await page.waitForFunction(() => {
        const n = document.querySelector("[data-camera-heading]");
        const camera = Number(n.dataset.cameraHeading),
          target = Number(n.dataset.travelHeading);
        return (
          Math.abs(((((target - camera + 540) % 360) + 360) % 360) - 180) < 0.15
        );
      });
      await page.waitForTimeout(750);
      const state = await bridge("map.status");
      assert.equal(state.mapFailed, false);
      assert.equal(state.traveledVisible, true);
      assert.equal(state.drawnLineCount, 2);
      assert(Math.abs(state.routeProgress - progress / 100) < 0.02);
      assert(
        state.forwardAngleErrorDeg >= 0 && state.forwardAngleErrorDeg < 5,
        `Road ahead must project upwards: ${state.forwardAngleErrorDeg.toFixed(1)} degrees`,
      );
      headingChecks.push({ progress, error_deg: state.forwardAngleErrorDeg });
    }
    await fs.writeFile(path.join(output, "guidance.png"), await captureApp());
    await page.getByText("시연 상태 설정", { exact: true }).click();
    for (const [label, state] of [
      ["위치 확인", "locating"],
      ["재탐색", "rerouting"],
      ["연결 실패", "offline"],
      ["도착", "arrived"],
    ]) {
      // These are explicit presentation test inputs, not location events.
      await page
        .getByRole("button", { name: label, exact: true })
        .dispatchEvent("click");
      await page.waitForFunction(
        (value) =>
          document.querySelector("[data-guidance-state]").dataset
            .guidanceState === value,
        state,
      );
      assert.equal(
        await page
          .locator("[data-guidance-state]")
          .getAttribute("data-guidance-state"),
        state,
      );
      assert.equal(
        await page.locator(".chick-marker").getAttribute("data-moving"),
        "false",
      );
    }
    // Arriving in the simulation keeps the actual map until the user ends guidance.
    assert.equal(
      await page.getByRole("heading", { name: "주행 결과" }).count(),
      0,
    );
    assert.equal((await bridge("map.status")).visible, true);
    await page.getByText("시연 상태 설정", { exact: true }).click();
    await assertActionSurfaces(page);
    assert.equal(
      await page
        .getByRole("button", { name: "안내 종료" })
        .getAttribute("data-action"),
      "primary",
    );
    await fs.writeFile(
      path.join(output, "arrived-map.png"),
      await captureApp(),
    );
    await page.getByRole("button", { name: "안내 종료", exact: true }).click();
    await page
      .getByRole("heading", { name: "주행 결과", exact: true })
      .waitFor();
    await page.getByText("+0 XP", { exact: true }).waitFor();
    await assertActionSurfaces(page);
    await fs.writeFile(
      path.join(output, "trip-result.png"),
      await captureApp(),
    );
    assert.equal(await page.getByText("보상 예시 보기", { exact: true }).count(), 0);
    await page
      .getByRole("button", { name: "아바타 상세 보기", exact: true })
      .click();
    await page
      .getByRole("button", { name: "탐험 단계 미리보기", exact: true })
      .click();
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .click();
    await page.getByText("100%", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "경로 비교로 돌아가기", exact: true })
      .click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await rendered(selected);
    assert.equal((await bridge("map.status")).following, false);
    assert.equal(
      await page
        .locator(`[data-route-card-id="${selected}"]`)
        .getAttribute("aria-checked"),
      "true",
    );
    await page
      .getByRole("link", { name: "병아리 방향 보기", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "미리보기 설정", exact: true })
      .waitFor();
    const clearedMap = await bridge("map.status");
    assert.equal(
      clearedMap.visible,
      false,
      "Native map must disappear on document navigation",
    );
    assert.equal(clearedMap.routeCount, -1);
    for (let i = 0; i < 8; i++) {
      await page
        .getByRole("button", { name: `${i * 45}°`, exact: true })
        .click();
      await page.waitForFunction(
        (value) =>
          document.querySelector(".chick-marker").dataset.direction ===
          String(value),
        i,
      );
    }
    await page.getByRole("button", { name: "경로 재생", exact: true }).click();
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "true",
    );
    await page.locator(".vehicle-phone").scrollIntoViewIfNeeded();
    await fs.writeFile(path.join(output, "chick.png"), await captureApp());
    await page.getByRole("button", { name: "일시정지", exact: true }).click();
    assert.equal(
      await page.locator(".chick-marker").getAttribute("data-moving"),
      "false",
    );
    await page
      .getByRole("link", { name: "경로 비교로 돌아가기", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "경로 비교", exact: true })
      .waitFor();
    await page.goto(
      "https://appassets.androidplatform.net/assets/ui-preview/index.html?native=1",
    );
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await page.getByRole("button", { name: "내 정보", exact: true }).click();
    await page
      .getByRole("button", { name: "내 아바타 상세 보기", exact: true })
      .click();
    await page
      .getByRole("button", { name: "경험 단계 미리보기", exact: true })
      .click();
    await page.getByRole("heading", { name: "경험", exact: true }).waitFor();
    await page
      .getByRole("button", { name: "입문 단계 미리보기", exact: true })
      .click();
    const portrait = page.locator(".avatar-portrait");
    await portrait.getByText("Lv. 2", { exact: true }).waitFor();
    assert.match(
      await portrait.evaluate((el) => getComputedStyle(el).backgroundImage),
      /linear-gradient/,
    );
    await assertActionSurfaces(page);
    await portrait.scrollIntoViewIfNeeded();
    await fs.writeFile(
      path.join(output, "avatar-profile.png"),
      await captureApp(),
    );
    await fs.writeFile(
      path.join(output, "result.json"),
      JSON.stringify(
        {
          source: "REPLAY",
          candidates: input.response.routes.length,
          geometry_counts: input.response.routes.map((r) => r.geometry.length),
          native_sdk_ready: true,
          card_to_native_selection: true,
          selected_route_preview: true,
          guidance_states: 5,
          chick_directions: 8,
          animation_play_pause: true,
          document_navigation_clears_native_map: true,
          native_camera_follows_replay: true,
          chick_centered: true,
          camera_center_error_m: centeredCamera.cameraErrorM,
          follow_zoom: centeredCamera.followZoom,
          marker_size_css_px: 50,
          forward_alignment: headingChecks,
          traveled_route_faded: true,
          explicit_end_after_arrival: true,
          replay_result_no_award: true,
          avatar_from_result_and_profile: true,
          action_surfaces_and_avatar_gradient: true,
          live_route_query_verified: false,
          gps_verified: false,
        },
        null,
        2,
      ),
    );
    console.log(
      "PASS: installed Android UI, actual native map/route layers, saved candidates, selection continuity, 5 guidance states, 8 chick directions, play/pause, mobile width; live route query/GPS not tested",
    );
  } catch (error) {
    await fs
      .writeFile(path.join(output, "blocked.png"), await captureApp())
      .catch(() => {});
    throw error;
  } finally {
    await device.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

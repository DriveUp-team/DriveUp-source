// Run only on the designated physical phone after installing the candidate APK.
// The only new record is a clearly marked saved-route REPLAY. No live GPS or
// reward claim is requested. Do not read or log the user's places or credentials.
const { _android } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const pkg = "com.driveup.app";
const checks = (
  process.env.DRIVEUP_ANDROID_CHECKS || "routes,settings,edge,ime,preferences"
).split(",");
const output = path.resolve(
  process.env.DRIVEUP_ANDROID_QA_OUT ||
    path.join(__dirname, "../../data/private/android-back-retry"),
);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(read, timeout = 9000) {
  const end = Date.now() + timeout;
  do {
    if (await read()) return true;
    await sleep(180);
  } while (Date.now() < end);
  return false;
}

async function main() {
  const devices = await _android.devices();
  const serial = process.env.DRIVEUP_ANDROID_SERIAL;
  const device = serial
    ? devices.find((d) => d.serial() === serial)
    : devices.length === 1
      ? devices[0]
      : null;
  assert(device, "Select the connected phone with DRIVEUP_ANDROID_SERIAL");
  await fs.mkdir(output, { recursive: true });
  const shell = async (cmd) => (await device.shell(cmd)).toString();
  const foreground = async () =>
    (await shell("dumpsys window"))
      .split("\n")
      .some(
        (line) => line.includes("mCurrentFocus=") && line.includes(pkg + "/"),
      );
  async function systemBack() {
    assert(await foreground(), "DriveUp must be foreground for Back");
    await shell("input keyevent 4");
  }
  async function snap(filename) {
    assert(await foreground(), "DriveUp must be foreground before capture");
    const bytes = await device.screenshot();
    assert(await foreground(), "DriveUp must be foreground after capture");
    await fs.writeFile(path.join(output, filename), bytes);
  }
  async function launch(savedRoute = false) {
    const intent =
      "am start -S -W -n " +
      pkg +
      "/.DesignPreviewActivity" +
      (savedRoute ? " --ez saved_route_preview true" : "");
    assert.match(await shell(intent), /Status: ok/);
    const page = await (await device.webView({ pkg })).page();
    page.setDefaultTimeout(14000);
    await page.waitForURL(
      savedRoute
        ? "**/qa/handoff-routes.html?native=1"
        : "**/index.html?native=1",
    );
    assert(
      await poll(foreground),
      "Unlock the phone and keep DriveUp in front",
    );
    return page;
  }
  const button = (page, name) =>
    page.getByRole("button", { name, exact: true });
  const heading = (page, name) =>
    page.getByRole("heading", { name, exact: true }).waitFor();
  async function home() {
    const page = await launch();
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await button(page, "목적지").waitFor();
    return page;
  }
  // Only read-only bridge commands. The app's own onmessage remains connected.
  const bridge = (page, action) =>
    page.evaluate(
      (action) =>
        new Promise((resolve, reject) => {
          const native = window.DriveUpNative,
            id = "qa-" + crypto.randomUUID(),
            prior = native.onmessage;
          const done = () => {
            if (native.onmessage === listener) native.onmessage = prior;
          };
          const timer = setTimeout(() => {
            done();
            reject(Error("Bridge read timed out"));
          }, 5000);
          function listener(event) {
            prior?.(event);
            const reply = JSON.parse(event.data);
            if (reply.id !== id) return;
            clearTimeout(timer);
            done();
            if (reply.ok) resolve(reply.data);
            else reject(Error("Bridge read failed"));
          }
          native.onmessage = listener;
          native.postMessage(JSON.stringify({ action, id, payload: {} }));
        }),
      action,
    );
  const recordKeys = (page, prefix) =>
    page.evaluate(
      (prefix) =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith(prefix))
          .sort(),
      prefix,
    );
  const report = { source: "physical-android", tests: {} };
  let failed = false;
  async function run(name, check) {
    if (!checks.includes(name)) return;
    try {
      report.tests[name] = { passed: true, ...(await check()) };
    } catch (error) {
      failed = true;
      report.tests[name] = {
        passed: false,
        reason: error.message.split("\n")[0],
      };
    }
    await fs.writeFile(
      path.join(output, name + ".json"),
      JSON.stringify(report.tests[name], null, 2),
    );
    console.log(name, JSON.stringify(report.tests[name]));
  }
  try {
    await run("routes", async () => {
      const page = await launch(true);
      await heading(page, "경로 비교");
      const selected = page.getByRole("radio", { checked: true });
      await selected.waitFor();
      const routeId = await selected.getAttribute("data-route-card-id");
      const scope = (await bridge(page, "history.scope")).id;
      assert.match(scope, /^[a-f0-9-]{36}$/i);
      const prefix = "driveup.trip-history.v1.native." + scope + ".";
      const before = await recordKeys(page, prefix);
      const nativeMap = await poll(async () => {
        const state = await bridge(page, "map.status");
        return (
          state.ready &&
          state.selectedRouteId === routeId &&
          state.source === "REPLAY"
        );
      });
      await button(page, "안내 화면 미리보기").click();
      await heading(page, "저장 경로 재생");
      await button(page, "가상 이동 재생").click();
      await page.waitForFunction(
        () =>
          Number(document.querySelector("[data-progress]")?.dataset.progress) >
          0,
      );
      await systemBack();
      await heading(page, "경로 비교");
      assert.equal(await selected.getAttribute("data-route-card-id"), routeId);
      assert.deepEqual(await recordKeys(page, prefix), before);
      assert.equal(
        await page.getByRole("heading", { name: "주행 결과" }).count(),
        0,
      );
      // Never evict an existing entry for a device test.
      const reuse = process.env.DRIVEUP_ANDROID_REUSE_REPLAY === "1";
      if (!reuse && before.length >= 50)
        return {
          native_map_rendered: nativeMap,
          back_cancelled: true,
          completion_skipped: "existing history at capacity",
        };

      let expected, after;
      if (reuse) {
        // Recheck a newer APK using the prior test's REPLAY without adding a duplicate.
        after = before;
        await page.goto(
          new URL("../index.html?native=1&view=history", page.url()).href,
        );
      } else {
        await button(page, "안내 화면 미리보기").click();
        await heading(page, "저장 경로 재생");
        await button(page, "안내 종료").click();
        await heading(page, "주행 결과");
        await page.getByText("+0 XP", { exact: true }).waitFor();
        await snap("replay-result.png");
        after = await recordKeys(page, prefix);
        assert.equal(after.length, before.length + 1);
        expected = await page.locator(".trip-result-card").allInnerTexts();
        await page
          .getByRole("link", { name: "주행 기록 보기", exact: true })
          .click();
      }
      await page.waitForURL("**/index.html?native=1&view=history");
      const row = page
        .locator(".trip-history-row")
        .filter({ has: page.locator('[data-source="REPLAY"]') })
        .filter({ has: page.getByTitle("출발지", { exact: true }) })
        .filter({ has: page.getByTitle("목적지", { exact: true }) });
      await row.first().click();
      await heading(page, "주행 결과");
      await page.getByText("+0 XP", { exact: true }).waitFor();
      expected ??= await page.locator(".trip-result-card").allInnerTexts();
      await button(page, "아바타 상세 보기").click();
      await heading(page, "아바타 상세");
      await systemBack();
      await heading(page, "주행 결과");
      assert.deepEqual(
        await page.locator(".trip-result-card").allInnerTexts(),
        expected,
      );
      assert.equal(await button(page, "이용 완료 직접 확인").count(), 0);
      await systemBack();
      await page.getByRole("tabpanel", { name: "주행 기록" }).waitFor();
      assert.deepEqual(await recordKeys(page, prefix), after);
      await systemBack();
      await page.waitForURL("**/qa/handoff-routes.html?native=1");
      assert(await foreground());
      return {
        native_map_rendered: nativeMap,
        back_cancelled: true,
        new_records_on_cancel: 0,
        explicit_end_new_replay_records: reuse ? 0 : 1,
        checked_preexisting_test_result: reuse,
        awarded_xp: 0,
        archived_result_preserved: true,
        returned_to_previous_document: true,
      };
    });

    const openSettings = async (page) => {
      await button(page, "내 정보").click();
      await page.getByRole("button", { name: /알림 설정/ }).click();
      await heading(page, "알림 설정");
      return page.getByRole("switch", { name: "주행 기록 저장", exact: true });
    };
    const waitSaved = (page, checked) =>
      page
        .getByRole("switch", {
          name: "주행 기록 저장",
          exact: true,
          checked: checked === "true",
        })
        .waitFor();
    await run("settings", async () => {
      let page = await home();
      let toggle = await openSettings(page);
      const original = await toggle.getAttribute("aria-checked");
      assert(["true", "false"].includes(original));
      let restored = false;
      try {
        await toggle.click();
        const changed = original === "true" ? "false" : "true";
        await waitSaved(page, changed);
        // Restart immediately after the UI acknowledges the write. No pause,
        // Home transition or WebView flush gets a chance to save it for us.
        page = await home();
        toggle = await openSettings(page);
        assert.equal(await toggle.getAttribute("aria-checked"), changed);
        await systemBack();
        await heading(page, "내 정보");
        await page.getByRole("button", { name: /알림 설정/ }).click();
        const saved = page.getByRole("switch", { name: "주행 기록 저장" });
        assert.equal(await saved.getAttribute("aria-checked"), changed);
        await systemBack();
        await heading(page, "내 정보");
        // Also exercise an ordinary background and cold relaunch.
        await shell("input keyevent 3");
        assert(
          await poll(async () => !(await foreground())),
          "App did not enter background",
        );
        page = await home();
        toggle = await openSettings(page);
        assert.equal(await toggle.getAttribute("aria-checked"), changed);
        await toggle.click();
        await waitSaved(page, original);
        restored = true;
        await snap("notification-settings.png");
        await systemBack();
        await heading(page, "내 정보");
        return {
          persisted_after_immediate_forced_restart: true,
          persisted_after_back_and_reopen: true,
          persisted_after_background_and_cold_relaunch: true,
          restored: true,
          system_back_to_account: true,
        };
      } finally {
        if (!restored) {
          page = await home();
          toggle = await openSettings(page);
          if ((await toggle.getAttribute("aria-checked")) !== original) {
            await toggle.click();
            await waitSaved(page, original);
          }
        }
      }
    });
    await run("edge", async () => {
      if ((await shell("settings get secure navigation_mode")).trim() !== "2")
        return { skipped: "system gesture navigation is not enabled" };
      const page = await home();
      await openSettings(page);
      assert(await foreground(), "Keep DriveUp in front");
      const frame = await device.screenshot();
      assert(await foreground(), "Keep DriveUp in front");
      const width = frame.readUInt32BE(16),
        height = frame.readUInt32BE(20);
      const y = Math.round(height * 0.6);
      await shell(
        `input touchscreen swipe 1 ${y} ${Math.round(width * 0.35)} ${y} 280`,
      );
      await heading(page, "내 정보");
      assert(await foreground(), "DriveUp must still be open");
      return { left_edge_swipe_returned_to_account: true };
    });
    await run("ime", async () => {
      const page = await home();
      await button(page, "목적지").click();
      await heading(page, "목적지 선택");
      const shown = async () =>
        /\bmInputShown=true\b/.test(await shell("dumpsys input_method"));
      await page.getByRole("textbox").click();
      if (!(await poll(shown, 1800)))
        await device.tap(
          { clazz: "android.widget.EditText" },
          { timeout: 6500 },
        );
      assert(await poll(shown), "System keyboard did not open");
      await systemBack();
      assert(
        await poll(async () => !(await shown())),
        "First Back did not hide the IME",
      );
      await heading(page, "목적지 선택");
      await systemBack();
      await button(page, "목적지").waitFor();
      return {
        first_back_closed_keyboard: true,
        second_back_returned_home: true,
      };
    });
    await run("preferences", async () => {
      const page = await home();
      await button(page, "내 정보").click();
      await button(page, "내 운전 성향").click();
      await heading(page, "내 운전 성향");
      const retry = button(page, "다시 시도");
      const data = page.locator(".secondary-screen dl");
      await retry.or(data).waitFor({ timeout: 35000 });
      if (await retry.isVisible()) {
        // The actual preferences component replaces this button with its
        // pending state before the native read settles (possibly very fast).
        const previousButton = await retry.elementHandle();
        await retry.click();
        await page.waitForFunction((node) => !node.isConnected, previousButton);
        await previousButton.dispose();
        await retry.or(data).waitFor({ timeout: 35000 });
        const state = (await data.isVisible())
          ? "loaded"
          : "connection still unavailable";
        await systemBack();
        await heading(page, "내 정보");
        return { retry_exercised: true, state_after_retry: state };
      }
      await systemBack();
      await heading(page, "내 정보");
      return {
        retry_exercised: false,
        reason: "preferences loaded from current connection",
      };
    });
  } finally {
    await device.close();
  }
  if (failed) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

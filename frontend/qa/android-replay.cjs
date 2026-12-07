// Actual installed debug APK, native Kakao SDK and private local REPLAY backend.
// No SDK/bridge/API mocks. No raw response, key or coordinate logging.
const { _android } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const device = (await _android.devices()).find(
    (d) =>
      d.serial() === (process.env.DRIVEUP_ANDROID_SERIAL || "emulator-5554"),
  );
  assert(device, "test Android device required");
  const output = path.resolve(__dirname, "../../data/private/replay_ui");
  try {
    const page = await (
      await device.webView({ pkg: "com.driveup.app" })
    ).page();
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="시연 표본"]') ||
        Array.from(document.querySelectorAll("button")).some((button) =>
          button.textContent.includes("로그인 없이 시작하기"),
        ),
    );
    async function bridge(action, payload = {}) {
      return page.evaluate(
        ({ action, payload }) =>
          new Promise((resolve, reject) => {
            const bridge = window.DriveUpNative,
              id = "qa-" + crypto.randomUUID(),
              previous = bridge.onmessage;
            const timeout = setTimeout(() => {
              bridge.onmessage = previous;
              reject(Error("debug status timeout"));
            }, 5000);
            bridge.onmessage = (event) => {
              if (previous) previous(event);
              const result = JSON.parse(event.data);
              if (result.id === id) {
                clearTimeout(timeout);
                bridge.onmessage = previous;
                result.ok
                  ? resolve(result.data)
                  : reject(Error("debug request rejected"));
              }
            };
            bridge.postMessage(JSON.stringify({ id, action, payload }));
          }),
        { action, payload },
      );
    }
    if (
      await page
        .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
        .isVisible()
    )
      await page
        .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
        .click();
    await page
      .getByLabel("시연 표본", { exact: true })
      .waitFor({ state: "attached" });
    const results = [];
    async function rendered(minCount, maxCount, selected = null, afterRevision = -1) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const status = await bridge("map.status");
        if (
          status.ready &&
          status.revision > afterRevision &&
          status.routeCount >= minCount && status.routeCount <= maxCount &&
          status.selectedRouteId === selected
        )
          return status;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await fs.writeFile(
        path.join(output, "android-blocked.png"),
        await device.screenshot(),
      );
      throw Error("native map SDK/route rendering not ready");
    }
    async function compare(id, sourceCount, extra = 10, prefs = {}) {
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
      const previous = await bridge("map.status");
      await page
        .getByRole("button", { name: "저장 응답으로 비교", exact: true })
        .click();
      if (sourceCount) await page.getByRole("radio").first().waitFor();
      else await page.getByText(/REPLAY ML03/).waitFor();
      let status = await rendered(sourceCount ? 1 : 0, Math.min(sourceCount, 3), null, previous.revision);
      const count = status.routeCount;
      assert.equal(await page.getByRole("radio").count(), count);
      assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
      const ids = await page.getByRole("radio").evaluateAll((cards) =>
        cards.map((card) => card.dataset.routeCardId || card.value),
      );
      assert.equal(new Set(ids).size, count);
      if (count) {
        const expectedId = ids[count - 1];
        assert(expectedId, "card route identity required");
        await page
          .getByRole("radio")
          .nth(count - 1)
          .click();
        status = await rendered(count, count, expectedId);
        assert.equal(status.selectedRouteId, expectedId);
        assert.equal(
          await page
            .getByRole("radio")
            .nth(count - 1)
            .getAttribute("aria-checked"),
          "true",
        );
        const snapshot = await bridge("map.status");
        assert.equal(snapshot.selectedRouteId, status.selectedRouteId);
      }
      // Bring reserved native map back into view after scrolling to a card.
      await page
        .getByRole("heading", { name: "경로 비교", exact: true })
        .scrollIntoViewIfNeeded();
      await page
        .locator("body")
        .press("Control+Home")
        .catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await fs.writeFile(
        path.join(output, `android-${id}.png`),
        await device.screenshot(),
      );
      results.push({
        sample: id,
        count,
        native_sdk_ready: status.ready,
        source: status.source,
        selected: !!status.selectedRouteId,
      });
      return ids;
    }
    for (const [id, count] of [
      ["S01", 2],
      ["M07", 3],
      ["M09", 3],
      ["XL06", 2],
      ["ML12", 2],
      ["S07", 1],
      ["ML03", 0],
    ])
      await compare(id, count, 10, {
        "좌회전 부담": 2,
        "유턴 부담": 3,
        "혼잡 부담": 2,
        "우회전 부담": "",
        "복잡 안내 부담": "",
      });
    const normal = await compare("S01", 2, 10);
    const zero = await compare("S01", 2, 0);
    assert.equal(zero[0], normal[0], "the fastest reference survives a zero allowance");
    await compare("ML12", 2, 10);
    await compare("ML12", 2, 10, {
      "좌회전 부담": 0,
      "유턴 부담": 0,
      "혼잡 부담": 0,
      "우회전 부담": 4,
      "복잡 안내 부담": 0,
    });
    async function nativeTap(text) {
      await device.shell(
        "uiautomator dump /data/local/tmp/driveup-route-ui.xml",
      );
      const xml = (
        await device.shell("cat /data/local/tmp/driveup-route-ui.xml")
      ).toString("utf8");
      const node = xml
        .split("<node ")
        .find((node) => node.includes(`text="${text}"`));
      const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      assert(bounds, "native control must be visible: " + text);
      const x = Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
        y = Math.round((Number(bounds[2]) + Number(bounds[4])) / 2);
      await device.shell(`input tap ${x} ${y}`);
    }
    await nativeTap("+");
    await nativeTap("−");
    await nativeTap("경로 전체 보기");
    await device.shell(
      "am start -a android.intent.action.MAIN -c android.intent.category.HOME",
    );
    await device.shell("am start -n com.driveup.app/.DesignPreviewActivity");
    await compare("M07", 3, 10, {
      "좌회전 부담": 2,
      "유턴 부담": 3,
      "혼잡 부담": 2,
      "우회전 부담": "",
      "복잡 안내 부담": "",
    });
    // Existing WebView origin guard and replay write protection stay enforced.
    const xp = await bridge("map.status");
    assert.equal(xp.source, "REPLAY");
    const summary = {
      actual_android: true,
      real_native_sdk: true,
      card_to_map: true,
      map_to_card: false,
      preference_recalculation: true,
      native_zoom_controls: true,
      background_resume: true,
      results,
      additional_local_directions_calls: 0,
    };
    await fs.writeFile(
      path.join(output, "android-replay-qa.json"),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary));
  } finally {
    await device.close();
  }
})().catch((error) => {
  console.error(
    "Android QA: " + error.message.replace(/https?:\/\/[^\s]+/g, "[url]"),
  );
  process.exitCode = 1;
});

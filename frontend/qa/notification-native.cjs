// Exercise the production settings screen against a native transport double that outlives each WebView.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const root = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  let disk, replyWrite, onWrite;
  const legacyReads = [];
  async function launch(withLegacy) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.route("**/*", async (r) => {
      const url = new URL(r.request().url());
      if (url.host !== "appassets.androidplatform.net") return r.abort();
      return r.fulfill({
        response: await r.fetch({
          url: new URL(url.pathname + url.search, root).href,
        }),
      });
    });
    await page.exposeFunction("fakeNative", async ({ id, action, payload }) => {
      let data = {},
        ok = true;
      if (action === "notifications.read") {
        legacyReads.push(payload.legacy);
        disk ??= { ...payload.legacy };
        data = disk;
      }
      if (action === "notifications.write") {
        onWrite(payload);
        ok = await new Promise((resolve) => {
          replyWrite = resolve;
        });
        if (ok) disk = { ...disk, [payload.kind]: payload.enabled };
        data = disk;
      }
      if (action === "preferences")
        data = { left_turn: 1, uturn: 1, congestion: 1, max_extra_minutes: 10 };
      if (action === "history.scope")
        data = { id: "12345678-1111-2222-3333-444444444444" };
      return { id, ok, data };
    });
    await page.addInitScript((seed) => {
      if (seed) localStorage.setItem("driveup.in-app-notices.v1.level", "off");
      const bridge = (window.DriveUpNative = {
        onmessage: null,
        async postMessage(text) {
          const response = await window.fakeNative(JSON.parse(text));
          bridge.onmessage({ data: JSON.stringify(response) });
        },
      });
    }, withLegacy);
    await page.goto(
      "https://appassets.androidplatform.net/index.html?native=1",
    );
    await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await page.getByRole("button", { name: "내 정보", exact: true }).click();
    await page.getByRole("button", { name: "알림 설정", exact: true }).click();
    await page.getByRole("switch", { name: "주행 기록 저장" }).waitFor();
    return page;
  }
  try {
    const page = await launch(true);
    const saved = page.getByRole("switch", { name: "주행 기록 저장" });
    const level = page.getByRole("switch", { name: "아바타 레벨업" });
    assert.deepEqual(legacyReads[0], { saved: true, level: false });
    assert.equal(await level.getAttribute("aria-checked"), "false");
    const first = new Promise((resolve) => {
      onWrite = resolve;
    });
    await saved.click();
    await page
      .getByRole("status")
      .filter({ hasText: "설정을 저장하는 중" })
      .waitFor();
    assert.deepEqual(await first, { kind: "saved", enabled: false });
    assert(await saved.isDisabled());
    assert.equal(await saved.getAttribute("aria-checked"), "true");
    replyWrite(true);
    await page
      .locator('[role="switch"][aria-checked="false"]')
      .nth(1)
      .waitFor();
    const second = new Promise((resolve) => {
      onWrite = resolve;
    });
    await level.click();
    await page
      .getByRole("status")
      .filter({ hasText: "설정을 저장하는 중" })
      .waitFor();
    assert.deepEqual(await second, { kind: "level", enabled: true });
    replyWrite(false);
    await page
      .getByRole("alert")
      .filter({ hasText: "저장하지 못했어요" })
      .waitFor();
    assert.equal(await level.getAttribute("aria-checked"), "false");
    await page.close();

    const fresh = await launch(false);
    assert.deepEqual(legacyReads.at(-1), { saved: true, level: true });
    assert.equal(
      await fresh.locator('[role="switch"][aria-checked="false"]').count(),
      2,
    );
    console.log(
      "PASS native notice migration, write acknowledgement/failure, both preferences restored in fresh WebView storage",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

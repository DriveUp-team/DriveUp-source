// DOM layout + synthetic native pre-dispatch guard. Real device taps remain a separate check.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5174";
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const [width, height] of [
      [360, 695],
      [390, 844],
      [844, 360],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        hasTouch: true,
      });
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(base).origin) return route.continue();
        if (url.hostname !== "appassets.androidplatform.net")
          return route.abort();
        return route.fulfill({
          response: await context.request.get(base + url.pathname + url.search),
        });
      });
      await context.addInitScript(() => {
        const qa = (window.homeTouchQa = {
          layouts: [],
          swallowed: 0,
          phase: "STARTING",
          statusCalls: 0,
          route: null,
          wrongOwner: false,
        });
        const bridge = (window.DriveUpNative = {
          onmessage: null,
          postMessage(text) {
            const m = JSON.parse(text);
            if (m.action === "map.layout" && m.payload.visible)
              qa.layouts.push(m.payload);
            if (m.action === "map.routes") qa.route = m.payload;
            const data =
              m.action === "map.status"
                ? {
                    owner: qa.wrongOwner ? "old-owner" : qa.route?.owner,
                    revision: qa.route?.revision,
                    visible: true,
                    ready: qa.phase === "READY",
                    sdk: { phase: qa.phase, failed: qa.phase === "FAILED" },
                  }
                : { accepted: true };
            if (m.action === "map.status") qa.statusCalls++;
            queueMicrotask(() =>
              bridge.onmessage?.({
                data: JSON.stringify({
                  id: m.id,
                  ok: true,
                  data,
                }),
              }),
            );
          },
        });
        // Native backdrop can cover the whole WebView; foreground rectangles must win.
        document.addEventListener(
          "pointerdown",
          (event) => {
            const layout = qa.layouts.at(-1);
            if (!layout) return;
            const blocked = layout.blocked?.some(
              (b) =>
                event.clientX >= b.x &&
                event.clientX <= b.x + b.width &&
                event.clientY >= b.y &&
                event.clientY <= b.y + b.height,
            );
            if (!blocked) {
              qa.swallowed++;
              event.preventDefault();
              event.stopImmediatePropagation();
            }
          },
          true,
        );
      });
      const page = await context.newPage();
      await page.goto(
        "https://appassets.androidplatform.net/qa/native-home-touch.html?native=1",
      );
      await page.waitForFunction(
        () => homeTouchQa.layouts.at(-1)?.blocked?.length >= 3,
      );
      const verify = async () => {
        const result = await page.evaluate(() => {
          const layout = homeTouchQa.layouts.at(-1);
          const blocked = layout.blocked;
          const controls = [
            ...document.querySelectorAll(".native-home button"),
          ].filter((el) => el.getClientRects().length && !el.disabled);
          const uncovered = controls
            .filter((el) => {
              const r = el.getBoundingClientRect(),
                x = r.x + r.width / 2,
                y = r.y + r.height / 2;
              return (
                x >= 0 &&
                x <= innerWidth &&
                y >= 0 &&
                y <= innerHeight &&
                !blocked.some(
                  (b) =>
                    x >= b.x &&
                    x <= b.x + b.width &&
                    y >= b.y &&
                    y <= b.y + b.height,
                )
              );
            })
            .map((el) => el.getAttribute("aria-label") || el.textContent);
          const opaque = [
            "html",
            "body",
            "#root",
            ".app-shell",
            ".app-shell > aside",
            ".screen-enter",
            ".native-home",
            ".home-map",
            ".native-map-slot",
          ].filter((selector) => {
            const s = getComputedStyle(document.querySelector(selector));
            return (
              s.backgroundColor !== "rgba(0, 0, 0, 0)" ||
              s.backgroundImage !== "none"
            );
          });
          return {
            uncovered,
            opaque,
            count: blocked.length,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
          };
        });
        assert.deepEqual(
          result.uncovered,
          [],
          `uncovered controls ${width}x${height}`,
        );
        assert.deepEqual(
          result.opaque,
          [],
          `opaque backdrop ${width}x${height}`,
        );
        assert(result.count <= 8);
        assert.equal(result.overflow, false);
      };
      await verify();
      if (width === 390 && height === 844) {
        const map = await page.locator(".native-home .home-map").boundingBox();
        assert.equal(map.width, width, "use the full phone width for the home map");
        assert(map.height >= 520, "reserve more of the portrait screen for the map");
        const target = process.env.DRIVEUP_HOME_SCREENSHOT;
        if (target) await page.screenshot({ path: target, animations: "disabled" });
      }
      for (const [name, expected] of [
        ["목적지", "dest"],
        ["성향 설정", "preferences"],
        ["나에게 맞는 길 찾기", "compare"],
        ["내 정보", "내 정보"],
      ]) {
        const button = page.getByRole("button", { name, exact: true });
        await button.tap();
        await page.waitForFunction(
          (value) =>
            document.querySelector("[data-last-action]")?.textContent === value,
          expected,
        );
      }
      await verify();
      if (width === 360) {
        await page.waitForFunction(() => homeTouchQa.statusCalls > 0);
        assert.equal(await page.locator(".native-map-error").count(), 0);
        const before = await page.evaluate(() => {
          homeTouchQa.phase = "FAILED";
          homeTouchQa.wrongOwner = true;
          return homeTouchQa.statusCalls;
        });
        await page.waitForFunction((n) => homeTouchQa.statusCalls > n, before);
        assert.equal(await page.locator(".native-map-error").count(), 0);
        await page.evaluate(() => {
          homeTouchQa.wrongOwner = false;
        });
        await page
          .getByRole("alert")
          .filter({ hasText: "지도를 불러오지 못했어요" })
          .waitFor();
        await page.evaluate(() => {
          homeTouchQa.phase = "READY";
        });
        await page.locator(".native-map-error").waitFor({ state: "detached" });
      }
      assert.equal(await page.evaluate(() => homeTouchQa.swallowed), 0);
      await context.close();
    }
    console.log(
      "PASS native home overlay payload, point guard + taps, dynamic card resize, transparent backdrop at360x695/390x844/844x360 (synthetic native dispatch)",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

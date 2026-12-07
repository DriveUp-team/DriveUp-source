// Normal index.html entry with a synthetic Android bridge; no account/server/device IO.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const packaged = process.env.DRIVEUP_PACKAGED_UI === "true";
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    for (const mode of [
      "preparing",
      "member-loading",
      "disabled",
      "enabled",
      "failure",
      "malformed",
    ]) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const errors = [];
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(base).origin) return route.continue();
        if (url.hostname !== "appassets.androidplatform.net")
          return route.abort();
        return route.fulfill({
          response: await context.request.get(base + url.pathname + url.search),
        });
      });
      await context.addInitScript((mode) => {
        const qa = (window.nativeEntryQa = { calls: [], deferred: {} });
        const bridge = (window.DriveUpNative = {
          onmessage: null,
          postMessage(text) {
            const request = JSON.parse(text);
            qa.calls.push(request);
            let data = {},
              ok = true;
            switch (request.action) {
              case "auth.status":
                ok = mode !== "failure";
                data =
                  mode === "malformed"
                    ? {}
                    : {
                        enabled: ["enabled", "preparing", "member-loading"].includes(mode),
                        signed_in: mode === "member-loading",
                        history_scope: "synthetic-history",
                      };
                break;
              case "auth.continue":
                data = { ready: true };
                break;
              case "status":
                data = { member_navigation: mode === "member-loading" };
                break;
              case "onboarding.read":
                data = {
                  status: "finished",
                  preferences: { left_turn: 4, uturn: 1, congestion: 3, max_extra_minutes: 7 },
                };
                break;
              case "auth.signOut":
                data = { enabled: true, signed_in: false };
                break;
              case "navigation.account.sync":
                // Release/disabled native capability rejects this action.
                ok = mode === "enabled" || mode === "member-loading";
                data = { revision: request.payload.revision };
                break;
              case "preferences":
                data = {
                  left_turn: 4,
                  uturn: 1,
                  congestion: 3,
                  max_extra_minutes: 7,
                };
                break;
              case "history.scope":
                data = { id: "legacy-native-account" };
                break;
              case "places":
                data = {
                  items: [
                    {
                      id: "native-place",
                      name: "네이티브 응답 장소",
                      address: "합성 장소",
                      latitude: 37,
                      longitude: 127,
                    },
                  ],
                };
                break;
              case "map.routes":
                data = { accepted: true };
                break;
              case "map.layout":
                data = { accepted: true };
                break;
              default:
                ok = false;
            }
            const respond = () =>
              bridge.onmessage?.({
                data: JSON.stringify({
                  id: request.id,
                  ok,
                  data,
                  error: "합성 연결 실패",
                }),
              });
            if (
              (mode === "preparing" &&
                ["auth.status", "auth.begin"].includes(request.action)) ||
              (mode === "member-loading" && request.action === "onboarding.read")
            )
              qa.deferred[request.action] = respond;
            else queueMicrotask(respond);
          },
        });
      }, mode);
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        "https://appassets.androidplatform.net/index.html?native&entry-qa=" +
          mode,
      );
      if (mode === "preparing") {
        async function validatePending(title, phase) {
          await page.getByText(title, { exact: true }).waitFor();
          for (const [width, height] of [
            [320, 568],
            [360, 780],
            [390, 844],
            [768, 1024],
            [1440, 900],
          ]) {
            await page.setViewportSize({ width, height });
            await page.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(resolve)),
                ),
            );
            const layout = await page
              .locator(".welcome-v2[data-preparing]")
              .evaluate((node) => {
                const scene = node.querySelector(".welcome-illustration");
                const picture = scene.querySelector("img");
                const box = node.querySelector(".preparation-status");
                const title = box
                  .querySelector("strong")
                  .getBoundingClientRect();
                const detail = box.querySelector("p").getBoundingClientRect();
                const spinner = box.querySelector(".preparation-status-indicator > span");
                const indicator = spinner.getBoundingClientRect();
                const spinnerStyle = getComputedStyle(spinner);
                const waiting = box.querySelector('[data-mascot="waiting"]');
                const mascotRect = waiting?.getBoundingClientRect();
                const art = picture.getBoundingClientRect();
                const status = box.getBoundingClientRect();
                return {
                  phase: node.dataset.preparing,
                  statusCenter: status.top + status.height / 2,
                  position: getComputedStyle(picture).objectPosition,
                  scene: scene.getBoundingClientRect().top,
                  image: art.top,
                  gapAfterFade:
                    box.getBoundingClientRect().top -
                    (art.top + art.height * 0.92),
                  copyGap: detail.top - title.bottom,
                  mascotWidth: mascotRect?.width,
                  waitingOnRight: Boolean(mascotRect && mascotRect.left > indicator.right &&
                    mascotRect.right <= innerWidth && mascotRect.top > indicator.top - 6),
                  font: getComputedStyle(box).fontFamily,
                  spinnerSize: spinnerStyle.width,
                  spinnerBeforeTitle: indicator.bottom < title.top,
                  animated: spinnerStyle.animationName !== "none",
                  frameHeight: innerHeight,
                  docHeight: document.documentElement.scrollHeight,
                };
              });
            assert.equal(layout.position, "50% 0%");
            assert.ok(Math.abs(layout.image - layout.scene) < 1);
            assert.ok(Math.abs(layout.scene) < 1, JSON.stringify(layout));
            assert.ok(
              layout.gapAfterFade >= 8,
              JSON.stringify(layout),
            );
            assert.equal(layout.phase, phase);
            assert.ok(layout.animated, JSON.stringify(layout));
            assert.equal(layout.waitingOnRight, true, JSON.stringify(layout));
            assert.equal(layout.mascotWidth, 108);
            assert.match(layout.font, /^"Pretendard Variable"/);
            assert.equal(layout.spinnerSize, "28px");
            assert.equal(layout.spinnerBeforeTitle, true);
            if (phase === "account") {
              assert.ok(
                Math.abs(layout.statusCenter - layout.frameHeight * 0.75) <= 1,
                JSON.stringify(layout),
              );
            } else {
              assert.ok(layout.gapAfterFade <= 14, JSON.stringify(layout));
            }
            assert.ok(
              layout.copyGap >= 1 && layout.copyGap <= 3,
              JSON.stringify(layout),
            );
            assert.ok(
              layout.docHeight <= layout.frameHeight + 1,
              JSON.stringify(layout),
            );
          }
        }
        await validatePending("계정 확인 중", "account");
        await page.evaluate(() => nativeEntryQa.deferred["auth.status"]());
        await page
          .getByRole("button", { name: "Google로 로그인", exact: true })
          .click();
        await validatePending("로그인 준비 중", "browser");
        await page.evaluate(() => nativeEntryQa.deferred["auth.begin"]());
      } else if (mode === "member-loading") {
        const preferencesCheck = page.getByRole("status").filter({
          hasText: "운전 성향 설정을 확인하고 있어요.",
        });
        await preferencesCheck.waitFor();
        assert.equal(await page.getByRole("button", { name: "로그아웃" }).count(), 0);
        const area = await preferencesCheck.boundingBox();
        assert(area && Math.abs(area.y + area.height / 2 - 844 / 2) < 3);
        await page.evaluate(() => nativeEntryQa.deferred["onboarding.read"]());
        await page.getByRole("button", { name: "내 정보", exact: true }).waitFor();
      } else if (mode === "disabled" && !packaged) {
        await page
          .getByRole("button", { name: /로그인 없이 시작하기/ })
          .click();
        await page
          .getByRole("button", { name: "내 정보", exact: true })
          .waitFor();
        await page.getByText("출발 · 현재 위치", { exact: true }).waitFor();
        await page.getByRole("button", { name: "목적지", exact: true }).click();
        await page.getByRole("textbox").fill("네이티브");
        await page.getByRole("button", { name: "검색", exact: true }).click();
        await page.getByText("네이티브 응답 장소", { exact: true }).waitFor();
        const calls = await page.evaluate(() => nativeEntryQa.calls);
        assert(calls.some((call) => call.action === "preferences"));
        assert(
          calls.some(
            (call) => call.action === "places" && call.payload.q === "네이티브",
          ),
        );
        assert(
          !calls.some((call) =>
            [
              "auth.begin",
              "auth.continue",
              "auth.signOut",
              "navigation.account.sync",
            ].includes(call.action),
          ),
        );
      } else if (mode === "enabled") {
        const button = (name) => page.getByRole("button", { name, exact: true });
        const publicEntry = button("로그인 없이 운전학원 비교");
        await publicEntry.click();
        await page.getByRole("tab", { name: "운전학원 비교" }).waitFor();
        await page.getByRole("tab", { name: "학과시험 문제집" }).click();
        await page.getByRole("radio", { name: "10문제씩" }).waitFor();
        await button("← 돌아가기").click();
        await button("카카오로 로그인").waitFor();
        await publicEntry.click();
        const consumed = await page.evaluate(() =>
          !window.dispatchEvent(new Event("driveup-back", { cancelable: true })),
        );
        assert.ok(consumed, "Android back returns from public driving schools");
        await button("Google로 로그인").waitFor();
        const calls = await page.evaluate(() => nativeEntryQa.calls);
        assert(
          !calls.some(({ action }) =>
            ["auth.begin", "auth.continue", "navigation.account.sync", "preferences", "places"].includes(action) ||
            action.startsWith("member.") || action.startsWith("open."),
          ),
          "public license screens must not enter an account or fetch its private data",
        );
        assert.equal(await button("내 정보").count(), 0);
        assert.equal(await button("로그인 없이 시작하기").count(), 0);
      } else {
        const notices = {
          disabled: "로그인 서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.",
          failure: "합성 연결 실패",
          malformed: "로그인 상태를 확인하지 못했어요.",
        };
        await page.getByText(notices[mode], { exact: true }).waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: /로그인 없이 시작하기/ })
            .count(),
          0,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "내 정보", exact: true })
            .count(),
          0,
        );
        assert(
          !(await page.evaluate(() => nativeEntryQa.calls)).some(
            (call) =>
              call.action === "preferences" ||
              call.action === "navigation.account.sync",
          ),
        );
      }
      assert.deepEqual(errors, [], mode);
      await context.close();
    }
    console.log(
      `PASS native entry (${packaged ? "packaged UI" : "development UI"}): login, public license tabs and return, disabled auth and authentication errors`,
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

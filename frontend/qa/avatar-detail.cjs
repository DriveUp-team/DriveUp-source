const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const { pullRecords } = require("./pull-records.cjs");

// Local browser fixture. No account, device or growth write is involved.
const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
const output =
  process.env.DRIVEUP_AVATAR_EVIDENCE ||
  path.resolve(__dirname, "../../reports/avatar-detail-20261106");

(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    await fs.mkdir(output, { recursive: true });
    for (const mode of ["web-example", "android-member"]) {
      const native = mode !== "web-example";
      const member = mode === "android-member";
      const page = await browser.newPage({
        viewport: { width: 320, height: 640 },
      });
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (native && url.host === "appassets.androidplatform.net") {
          const response = await route.fetch({
            url: new URL(url.pathname + url.search, base).href,
          });
          return route.fulfill({ response });
        }
        if (url.origin === new URL(base).origin) return route.continue();
        return route.abort();
      });
      if (native) {
        await page.addInitScript(() => {
          const state = (window.__avatar = {
            fail: true,
            status: 404,
            reads: 0,
            snapshot: { xp: 265, level: 3, avatar_stage: "탐험" },
          });
          let signedIn = false;
          const preferences = {
            left_turn: 2,
            uturn: 2,
            congestion: 2,
            max_extra_minutes: 10,
          };
          window.DriveUpNative = {
            onmessage: null,
            postMessage(text) {
              const { id, action, payload } = JSON.parse(text);
              let data = {};
              let ok = true;
              switch (action) {
                case "auth.begin":
                  signedIn = true;
                  break;
                case "auth.signOut":
                  signedIn = false;
                  break;
                case "auth.continue":
                  data = { ready: signedIn };
                  break;
                case "navigation.account.sync":
                  data = { revision: payload.revision };
                  break;
                case "status":
                  data = { member_navigation: true };
                  break;
                case "member.active":
                  data = { attempt: null };
                  break;
                case "preferences":
                  data = preferences;
                  break;
                case "onboarding.read":
                  data = { status: "finished", preferences };
                  break;
                case "avatar.read":
                  data = { avatar_kind: "parrot" };
                  break;
                case "map.routes":
                  data = { accepted: true };
                  break;
                case "growth.read":
                  state.reads++;
                  ok = signedIn && !state.fail;
                  data = {
                    ...state.snapshot,
                    avatar_kind: "parrot",
                    completed_sessions: 13,
                    achievements: ["첫 경로 검색"],
                    notice: "시험 사용자 기록",
                  };
                  break;
              }
              if (
                ["auth.status", "auth.begin", "auth.signOut"].includes(action)
              )
                data = {
                  enabled: true,
                  signed_in: signedIn,
                  history_scope: signedIn ? "qa-avatar-member" : null,
                };
              queueMicrotask(() =>
                this.onmessage?.({
                  data: JSON.stringify({
                    id,
                    ok,
                    data,
                    ...(action === "growth.read" && !ok
                      ? { status: state.status }
                      : {}),
                  }),
                }),
              );
            },
          };
        });
      }
      await page.goto(
        native ? "https://appassets.androidplatform.net/?native=1" : base,
      );
      await page
        .getByRole("button", {
          name: member ? "카카오로 로그인" : "로그인 없이 시작하기",
          exact: true,
        })
        .click();
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      const entry = page.getByRole("button", { name: "내 아바타 상세 보기" });
      assert.equal(await entry.getAttribute("data-action"), "card");
      await entry.focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("heading", { name: "아바타 상세", exact: true })
        .waitFor();
      const hero = page.locator(".avatar-portrait");
      if (member) {
        await page
          .getByText("성장 기록 서비스 준비 중", { exact: true })
          .waitFor();
        assert.equal(await page.getByRole("alert").count(), 0);
        assert.equal(await page.locator(".avatar-record").count(), 0);
        await page.getByRole("button", { name: "경험 단계 미리보기" }).click();
        await hero.getByText("경험", { exact: true }).waitFor();
        await page.evaluate(() => {
          window.__avatar.fail = false;
        });
        await page.getByRole("button", { name: "다시 시도" }).click();
        await page.getByText("265 XP", { exact: true }).waitFor();
        assert.equal(
          await page.locator(".avatar-source").innerText(),
          "로그인 계정의 기록",
        );
        assert.match(await page.locator(".avatar-record").innerText(), /13회/);
        const reads = await page.evaluate(() => window.__avatar.reads);
        await page.getByRole("button", { name: "탐험 단계 미리보기" }).click();
        await hero.getByText("내 아바타", { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__avatar.reads), reads);
        await page.getByText("185 XP 남음", { exact: true }).waitFor();
        const progress = page.getByRole("progressbar", {
          name: "다음 아바타 단계까지의 진행도",
        });
        assert.equal(await progress.getAttribute("value"), "15");
        assert.equal(await progress.getAttribute("max"), "200");
        await page.evaluate(() => {
          window.__avatar.snapshot = {
            xp: 465,
            level: 4,
            avatar_stage: "경험",
          };
          window.dispatchEvent(new Event("driveup-native-resume"));
        });
        await page.getByText("마지막 성장 단계에 도달했어요.").waitFor();
        assert.equal(await progress.count(), 0);
        await page.evaluate(() => {
          window.__avatar.snapshot = {
            xp: 625,
            level: 5,
            avatar_stage: "마스터",
          };
          window.dispatchEvent(new Event("driveup-native-resume"));
        });
        await hero.getByText("마스터", { exact: true }).waitFor();
        assert.equal(await hero.locator("img").count(), 0);
        assert.equal(await progress.count(), 0);
        await page.evaluate(() => {
          window.__avatar.fail = true;
          window.__avatar.status = 503;
          window.dispatchEvent(new Event("driveup-native-resume"));
        });
        await page.getByRole("alert").waitFor();
        assert.equal(await page.locator(".avatar-record").count(), 0);
        await page.getByRole("button", { name: "이전 화면으로" }).click();
        await page.getByRole("button", { name: "기록", exact: true }).click();
        const achievements = page.getByRole("tabpanel", { name: "업적" });
        await achievements
          .getByText("성장 기록을 확인하지 못했어요", { exact: true })
          .waitFor();
        const readsBeforePull = await page.evaluate(
          () => window.__avatar.reads,
        );
        await page.evaluate(() => {
          window.__avatar.status = 404;
        });
        assert.equal(
          await achievements
            .getByRole("button", { name: "다시 불러오기" })
            .count(),
          0,
        );
        assert(await pullRecords(achievements.locator(".record-pull-refresh")));
        await achievements
          .getByText("성장 기록 서비스 준비 중", { exact: true })
          .waitFor();
        assert.equal(
          await page.evaluate(() => window.__avatar.reads),
          readsBeforePull + 1,
        );
        await page
          .getByRole("button", { name: "내 정보", exact: true })
          .click();
        await page.getByRole("button", { name: "내 아바타 상세 보기" }).click();
        await page
          .getByText("성장 기록 서비스 준비 중", { exact: true })
          .waitFor();
      } else {
        await page.getByRole("heading", { name: "예시 성장 기록" }).waitFor();
        await page.getByText("125 XP", { exact: true }).waitFor();
        await hero.getByText("입문", { exact: true }).waitFor();
        assert.equal(
          await hero.locator("img").getAttribute("data-mascot"),
          "prepare",
        );
        assert(
          await hero.evaluate((node) => {
            const label = node
              .querySelector(".avatar-identity")
              .getBoundingClientRect();
            const image = node.querySelector("img").getBoundingClientRect();
            return (
              getComputedStyle(node).backgroundImage.includes(
                "linear-gradient",
              ) &&
              image.bottom <= label.top &&
              Math.abs(
                image.left + image.width / 2 - label.left - label.width / 2,
              ) <= 1
            );
          }),
        );
        for (const pose of ["profile", "prepare", "search", "growth"]) {
          const image = page.locator(
            `.avatar-stages img[data-mascot="${pose}"]`,
          );
          await image.evaluate((node) => node.decode());
        }
        if (!native) {
          await page.screenshot({
            path: path.join(output, "avatar-320.png"),
            fullPage: true,
          });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.screenshot({
            path: path.join(output, "avatar-390.png"),
            fullPage: true,
          });
        }
        await page.getByRole("button", { name: "경험 단계 미리보기" }).click();
        await hero
          .getByRole("heading", { name: "경험", exact: true })
          .waitFor();
        assert.equal(
          await page.locator(".avatar-metrics dd").first().innerText(),
          "Lv. 2",
        );
      }
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.equal(
        await page
          .locator(".avatar-stages button")
          .evaluateAll((buttons) =>
            buttons.every((b) => b.getBoundingClientRect().height >= 44),
          ),
        true,
      );
      await page.getByRole("button", { name: "이전 화면으로" }).click();
      await page
        .getByRole("heading", { name: "내 정보", exact: true })
        .waitFor();
      assert.deepEqual(pageErrors, []);
      await page.close();
    }
    console.log(
      "PASS: web preview and Android member avatars, growth read and retry, current and future stages, maximum XP display, accessible stage previews and profile return",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

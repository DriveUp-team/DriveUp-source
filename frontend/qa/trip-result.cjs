// Synthetic results only. Check reward provenance and how the result reads on a small screen.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { chromium } = require("playwright");

(async () => {
  const { createServer } = await import("vite");
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: "error",
  });
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    const { default: TripResult } = await server.ssrLoadModule(
      "/src/components/TripResult.tsx",
    );
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
    });
    const css = await fs.readFile(
      path.resolve(__dirname, "../src/components/trip-result.css"),
      "utf8",
    );
    const route = {
      id: "test",
      label: "선택 경로",
      distance_m: 1900,
      duration_sec: 600,
      left_turn_count: 0,
      uturn_count: null,
    };
    const base = {
      route,
      originName: "LongOrigin".repeat(10),
      destinationName: "서울시청",
      onDone() {},
      selfReport: { status: "idle", onSubmit() {} },
    };
    const finish = {
      locationSource: "LIVE",
      usedReplay: false,
      elapsedSec: 83,
      progress: 0.7,
      replayEndReached: false,
      selfReportAvailable: true,
    };
    const reward = {
      xp: 110,
      level: 2,
      avatar_stage: "입문",
      completed_sessions: 1,
      achievements: ["첫 이용 완료"],
      notice: "이용 경험",
      awarded_xp: 20,
      already_completed: false,
      previousLevel: 1,
    };
    async function show(props) {
      const html = renderToStaticMarkup(
        React.createElement(TripResult, { ...base, ...props }),
      );
      await page.setContent(
        "<style>*{box-sizing:border-box}body{margin:0;font-family:sans-serif} dl,h2,p{margin:0}" +
          css +
          "</style>" +
          html,
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      return page.locator("body").innerText();
    }
    for (const mode of ["REPLAY", "LIVE"]) {
      const text = await show({
        finish: { ...finish, locationSource: mode, usedReplay: true },
        reward,
      });
      assert(
        text.includes("+0 XP") &&
          text.includes("레벨 변화 없음") &&
          !text.includes("+20 XP"),
      );
      assert.equal(
        await page.getByRole("button", { name: "이용 완료 직접 확인" }).count(),
        0,
      );
      assert(!text.includes("보상 예시"));
    }
    const live = await show({ finish });
    assert(
      live.includes("1분 23초") &&
        live.includes("70%") &&
        live.includes("미확정"),
    );
    assert(
      await page
        .getByRole("button", { name: "이용 완료 직접 확인" })
        .isVisible(),
    );
    const confirmed = await show({ finish, reward });
    const unavailable = await show({
      finish: { ...finish, selfReportAvailable: false },
    });
    assert(!unavailable.includes("이용 완료 직접 확인"));
    assert(
      confirmed.includes("+20 XP") &&
        confirmed.includes("Lv.1 → Lv.2") &&
        confirmed.includes("누적 110 XP"),
    );
    const duplicate = await show({
      finish,
      reward: { ...reward, awarded_xp: 0, already_completed: true },
    });
    assert(
      duplicate.includes("+0 XP") &&
        !duplicate.includes("Lv.1 → Lv.2") &&
        duplicate.includes("이미 보상"),
    );
    const unknown = await show({
      finish: {
        ...finish,
        locationSource: "NONE",
        progress: null,
        selfReportAvailable: false,
      },
      reward,
    });
    assert(
      unknown.includes("정보 없음") &&
        unknown.includes("미확정") &&
        !unknown.includes("직접 확인") &&
        !unknown.includes("+20 XP"),
    );
    console.log(
      "PASS: replay/mixed rewards excluded, explicit live confirmation, level up, duplicate, no location, 320px layout",
    );
  } finally {
    await browser.close();
    await server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

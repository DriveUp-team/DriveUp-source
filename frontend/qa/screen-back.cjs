const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = new URL(process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173");
const previous = new URL("/qa-back-entry", base).href;
const origin = { latitude: 37, longitude: 127 };
const destination = { latitude: 37.01, longitude: 127.01 };
const saved = {
  request: { origin, destination },
  response: {
    mode: "REPLAY",
    status: "OK",
    search_id: null,
    fastest_route_id: "back-test",
    recommended_route_id: "back-test",
    reason: "시험 경로",
    warnings: [],
    routes: [
      {
        id: "back-test",
        duration_sec: 300,
        distance_m: 1000,
        left_turns: 1,
        uturns: 0,
        right_turns: 0,
        congestion: null,
        burden_score: null,
        geometry: [origin, destination],
      },
    ],
  },
};

async function exercise(browser, entry, verify) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    permissions: ["geolocation"],
  });
  // Every route search gets a fresh synthetic fix, including after a Back traversal.
  await page.addInitScript((coordinates) => {
    const deliver = (callback) =>
      callback({
        coords: { ...coordinates, accuracy: 5, heading: null },
        timestamp: Date.now(),
      });
    Object.defineProperty(navigator, "geolocation", {
      value: {
        getCurrentPosition: deliver,
        watchPosition(callback) {
          deliver(callback);
          return 1;
        },
        clearWatch() {},
      },
    });
  }, origin);
  page.setDefaultTimeout(6500);
  const errors = [],
    writes = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base.origin) return route.abort();
    if (url.href === previous)
      return route.fulfill({
        contentType: "text/html",
        body: `<h1>Prior document</h1><a href="${entry}">Open DriveUp</a>`,
      });
    if (url.pathname === "/__handoff__/routes")
      return route.fulfill({ json: saved });
    if (route.request().method() !== "GET") writes.push(url.pathname);
    return route.continue();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  // history.back() performs an actual browser history traversal; dispatching a
  // synthetic popstate would neither move the index nor expose extra entries.
  const backTo = async (locator) => {
    await page.evaluate(() => window.history.back());
    await locator.waitFor();
  };
  const countTrips = () =>
    page.evaluate(
      () =>
        Object.keys(localStorage).filter((name) =>
          name.startsWith("driveup.trip-history.v1."),
        ).length,
    );
  try {
    await page.goto(previous);
    await page.getByRole("link", { name: "Open DriveUp" }).click();
    await verify({ page, button, heading, backTo, countTrips });
    // The browser toolbar must still be able to leave the actual root document.
    await page.goBack({ waitUntil: "commit", timeout: 6500 });
    await heading("Prior document").waitFor();
    assert.equal(page.url(), previous);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [], "Back must not submit a trip or a reward");
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    await exercise(
      browser,
      "/index.html",
      async ({ page, button, heading, backTo, countTrips }) => {
        const guest = page.getByRole("button", {
          name: /로그인 없이 시작하기/,
        });
        await guest.click();
        await button("내 정보").click();
        await button("환경 설정").click();
        await heading("환경 설정").waitFor();
        await backTo(heading("내 정보"));
        await button("환경 설정").click();
        await button("내 정보로 돌아가기").click();
        await button("즐겨찾는 장소").click();
        await button("장소 추가").click();
        await button("장소 검색").click();
        await backTo(heading("장소 등록"));
        await button("이전 화면으로").click();
        await heading("즐겨찾는 장소").waitFor();
        await backTo(heading("내 정보"));
        await button("내 아바타 상세 보기").click();
        await backTo(heading("내 정보"));
        await backTo(button("목적지"));
        await button("목적지").click();
        await heading("목적지 선택").waitFor();
        await backTo(button("목적지"));

        assert.equal(await button("출발지").count(), 0);
        await button("목적지").click();
        await page.getByRole("textbox").fill("강남역");
        await button("검색").click();
        await page
          .getByRole("list", { name: "검색 결과" })
          .getByRole("button")
          .filter({ hasText: "강남역" })
          .click();
        await page.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
        const candidate = page.getByRole("radio").last();
        await candidate.check();
        await button("선택한 경로 확인").click();
        await heading("선택 경로 상세").waitFor();
        assert.equal(await button("안내 시작").isDisabled(), true);
        await page
          .getByText("실시간 길안내를 이용하려면 로그인해 주세요.")
          .waitFor();
        await backTo(candidate);
        assert.equal(await candidate.isChecked(), true);
        assert.equal(await countTrips(), 0);
        assert.equal(await heading("주행 결과").count(), 0);
        await backTo(button("목적지"));
        await backTo(guest);
      },
    );
    // A direct link to history starts at a real root. Switching back to that
    // tab through the UI must retire its guard even if we immediately reenter.
    await exercise(
      browser,
      "/index.html?view=history",
      async ({ page, button, heading, backTo }) => {
        await heading("내 성장 기록").waitFor();
        await button("내 정보").click();
        await button("기록").click();
        await button("내 정보").click();
        await button("환경 설정").click();
        await page.goBack({ waitUntil: "commit", timeout: 6500 });
        await heading("내 정보").waitFor();
        await backTo(heading("내 성장 기록"));
      },
    );
    await exercise(
      browser,
      "/qa/handoff-routes.html",
      async ({ page, button, heading, backTo, countTrips }) => {
        const start = button("안내 화면 미리보기");
        const candidate = page.getByRole("radio").first();
        await candidate.waitFor();
        assert.equal(await start.isDisabled(), true);
        await candidate.click();
        await start.click();
        await backTo(start);
        assert.equal(await candidate.isChecked(), true);
        assert.equal(await countTrips(), 0);
        await start.click();
        await button("안내 종료").click();
        await button("아바타 상세 보기").click();
        await backTo(heading("주행 결과"));
        await button("경로 비교로 돌아가기").click();
        await start.waitFor();
        assert.equal(await countTrips(), 1);
      },
    );
    console.log(
      "PASS: real browser Back, nested settings/search/edit, tab origin, cancel vs explicit finish, history/avatar returns, standalone replay and root document exit",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

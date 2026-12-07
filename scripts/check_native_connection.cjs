const { chromium } = require("../frontend/node_modules/playwright");
const fs = require("fs");
const path = require("path");
fs.mkdirSync("reports", { recursive: true });
(async () => {
  const root = path.resolve(
    process.env.DRIVEUP_ASSET_ROOT || "android/app/src/main/assets",
  );
  const codes = JSON.parse(
    fs
      .readFileSync(
        process.env.DRIVEUP_TEAM_CODES_FILE || "private/team-codes.json",
        "utf8",
      )
      .replace(/^\uFEFF/, ""),
  );
  const b = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const p = await b.newPage({ viewport: { width: 390, height: 760 } });
  const errors = [];
  let rawAnalysis;
  let failNext = false;
  p.on("pageerror", (e) => errors.push(e.message));
  await p.exposeFunction("__nativeTest", async (raw) => {
    const r = JSON.parse(raw);
    try {
      if (failNext && r.action === "analyze") throw Error("forced");
      let endpoint;
      let options = {
        headers: {
          "X-DriveUp-Team-Code": codes.demo1,
          "Content-Type": "application/json",
        },
      };
      if (r.action === "places")
        endpoint = "/api/v1/places?q=" + encodeURIComponent(r.payload.q);
      else if (r.action === "preferences") endpoint = "/api/v1/preferences";
      else if (r.action === "analyze") {
        endpoint = "/api/v1/routes/analyze";
        options.method = "POST";
        options.body = JSON.stringify(r.payload);
      } else if (r.action === "status") endpoint = "/api/v1/preview-status";
      else return { id: r.id, ok: true, data: {} };
      const res = await fetch(
        (process.env.DRIVEUP_API_URL || "http://127.0.0.1:8001") + endpoint,
        options,
      );
      if (!res.ok) throw Error("server");
      const data = await res.json();
      if (r.action === "analyze") rawAnalysis = data;
      return { id: r.id, ok: true, data };
    } catch {
      return { id: r.id, ok: false, error: "테스트 연결 실패" };
    }
  });
  await p.addInitScript(() => {
    window.DriveUpNative = {
      onmessage: null,
      postMessage(message) {
        window
          .__nativeTest(message)
          .then((r) => this.onmessage?.({ data: JSON.stringify(r) }));
      },
    };
  });
  await p.route("**/*", async (r) => {
    const u = new URL(r.request().url());
    if (u.host !== "appassets.androidplatform.net") return r.abort();
    const f = path.join(
      root,
      decodeURIComponent(u.pathname.replace(/^\/assets\//, "")),
    );
    const types = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".png": "image/png",
      ".woff2": "font/woff2",
    };
    return fs.existsSync(f)
      ? r.fulfill({
          path: f,
          contentType: types[path.extname(f)] || "application/octet-stream",
        })
      : r.fulfill({ status: 404, body: "" });
  });
  await p.goto(
    "https://appassets.androidplatform.net/assets/ui-preview/index.html?native=1",
  );
  await p.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
  await p.waitForTimeout(400);
  await p.screenshot({
    path: "reports/native-connected-home.png",
    fullPage: true,
  });
  const layout = await p.evaluate(() => ({
    transparent:
      getComputedStyle(document.body).backgroundColor === "rgba(0, 0, 0, 0)",
    chick:
      getComputedStyle(document.querySelector(".home-companion")).display !==
      "none",
    navBottom: Array.from(document.querySelectorAll('nav[aria-label="주요 메뉴"]')).map(el => el.getBoundingClientRect()).find(rect => rect.height > 0)?.bottom,
    height: innerHeight,
  }));
  if (
    !layout.transparent ||
    !layout.chick ||
    Math.abs(layout.navBottom - layout.height) > 1
  )
    throw Error("Native home layout regression: " + JSON.stringify(layout));
  for (const [field, query] of [
    ["출발지", "연습 출발지"],
    ["목적지", "연습 목적지"],
  ]) {
    await p.getByRole("button", { name: field, exact: true }).click();
    await p.getByRole("button", { name: query, exact: true }).click();
    await p
      .getByRole("list", { name: "검색 결과" })
      .getByRole("button")
      .first()
      .click();
  }
  await p.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
  await p.getByRole("radio").first().waitFor();
  if ((await p.getByRole("radio").count()) !== rawAnalysis.routes.length)
    throw Error("Candidate count mismatch");
  const card = await p.getByRole("radio").first().innerText();
  if (!card.includes(rawAnalysis.routes[0].left_turns + "회"))
    throw Error("Left turn mismatch");
  await p.getByRole("radio").last().click();
  await p.screenshot({
    path: "reports/native-connected-compare.png",
    fullPage: true,
  });
  await p
    .getByRole("button", { name: "선택한 경로 확인", exact: true })
    .click();
  await p.getByRole("heading", { name: "선택 경로 상세" }).waitFor();
  await p.getByRole("button", { name: /경로 비교로 돌아가기/ }).click();
  await p.getByRole("button", { name: "이전 화면으로", exact: true }).click();
  failNext = true;
  await p.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
  await p.getByText("경로를 비교하지 못했어요", { exact: true }).waitFor();
  if (await p.getByRole("radio").count())
    throw Error("Error fell back to fake results");
  if (errors.length) throw Error(errors.join());
  console.log(
    "LIVE server bridge adapter: preferences/search/routes/card fields/detail/error-no-fallback PASS",
  );
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

const { chromium } = require("../frontend/node_modules/playwright");
const fs = require("fs");
const path = require("path");
fs.mkdirSync("reports", { recursive: true });
(async () => {
  const root = path.resolve(
    process.env.DRIVEUP_ASSET_ROOT || "android/app/src/main/assets",
  );
  const b = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const p = await b.newPage({ viewport: { width: 390, height: 760 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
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
    if (!f.startsWith(root) || !fs.existsSync(f))
      return r.fulfill({ status: 404, body: "" });
    return r.fulfill({
      path: f,
      contentType: types[path.extname(f)] || "application/octet-stream",
    });
  });
  await p.goto(
    "https://appassets.androidplatform.net/assets/ui-preview/index.html",
  );
  await p.evaluate(() => document.fonts.ready);
  await p
    .getByRole("button", { name: "카카오로 로그인", exact: true })
    .waitFor();
  await p.screenshot({
    path: "reports/android-bundled-ui-browser.png",
    fullPage: true,
  });
  await p.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
  await p.getByRole("button", { name: "출발지", exact: true }).click();
  await p.getByRole("textbox").fill("서울시청");
  await p.getByRole("button", { name: "검색", exact: true }).click();
  await p.getByRole("list", { name: "검색 결과" }).waitFor();
  if (errors.length) throw Error(errors.join());
  console.log(
    "Bundled HTTPS-origin assets with external network blocked: welcome, local font, navigation, mock search PASS",
  );
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

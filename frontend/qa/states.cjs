const { chromium } = require("playwright");
const assertImages = require("./assert-images.cjs");

(async () => {
  const b = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const p = await b.newPage({ viewport: { width: 390, height: 844 } });
  await p.goto(process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173");
  await p.getByRole("button", { name: /시작하기/ }).click();
  await p.getByRole("button", { name: "목적지", exact: true }).click();
  const q = p.getByRole("textbox");
  const search = p.getByRole("button", { name: "검색", exact: true });

  await q.fill("없는장소");
  await search.click();
  await p.getByText("검색 결과가 없어요", { exact: true }).waitFor();

  await p.locator("[data-mascot=empty]").waitFor();
  await assertImages(p);
  await p.screenshot({ path: "qa/mobile-empty.png", fullPage: true });

  await q.fill("연결오류");
  await search.click();
  await p.getByRole("button", { name: "다시 시도" }).waitFor();

  await p.locator("[data-mascot=retry]").waitFor();
  await assertImages(p);
  await p.screenshot({ path: "qa/mobile-retry.png", fullPage: true });

  await q.fill("서울");
  await search.click();
  await p.getByRole("button", { name: "검색어 지우기" }).click();
  await p.waitForTimeout(1200);
  if (await p.getByRole("list", { name: "검색 결과" }).count())
    throw Error("Stale results");

  console.log("empty / failure / clear pending search PASS");
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

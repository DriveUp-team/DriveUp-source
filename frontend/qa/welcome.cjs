const { chromium } = require("playwright");

(async () => {
  const b = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const p = await b.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));

  for (const [name, width, height] of [
    ["mobile", 390, 844],
    ["small", 320, 640],
    ["desktop", 1440, 900],
  ]) {
    await p.setViewportSize({ width, height });
    await p.goto(process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173");
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(400);

    if (
      await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    )
      throw Error(name + " overflow");

    const img = p.locator(".welcome-illustration>img");
    await img.evaluate((i) => i.decode());

    if (
      await img.evaluate(
        (i) =>
          Math.abs(
            i.clientWidth / i.clientHeight - i.naturalWidth / i.naturalHeight,
          ) > 0.01,
      )
    )
      throw Error("Image distorted");

    await p.screenshot({ path: `qa/${name}-welcome.png`, fullPage: true });

    await p
      .getByRole("button", { name: "카카오로 로그인", exact: true })
      .click();
    await p
      .getByRole("status")
      .filter({ hasText: "카카오 로그인은 아직" })
      .waitFor();

    await p
      .getByRole("button", { name: "Google로 로그인", exact: true })
      .click();
    await p
      .getByRole("status")
      .filter({ hasText: "Google 로그인은 아직" })
      .waitFor();

    await p.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    await p.getByText("출발 · 현재 위치", { exact: true }).waitFor();
    await p.getByRole("button", { name: "목적지", exact: true }).waitFor();
    console.log(name + " welcome/social feedback/guest/image ratio PASS");
  }
  if (errors.length) throw Error(errors.join("\n"));
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

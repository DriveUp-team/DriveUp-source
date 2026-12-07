const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
(async () => {
  const origin = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 1000 },
  });
  const errors = [],
    external = [],
    sessions = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin !== origin &&
      !(
        url.hostname === "cdn.jsdelivr.net" &&
        url.pathname.includes("pretendard")
      )
    )
      external.push(url.hostname);
    if (/\/sessions/.test(url.pathname)) sessions.push(url.pathname);
  });
  try {
    await page.goto(origin + "/qa/handoff-routes.html");
    await page.getByRole("radio").nth(1).waitFor();
    const raw = await (
      await page.request.get(origin + "/__handoff__/routes")
    ).json();
    assert.equal(raw.response.mode, "REPLAY");
    assert.equal(raw.response.search_id, null);
    assert.equal(
      await page.getByRole("radio").count(),
      raw.response.routes.length,
    );
    for (const route of raw.response.routes) {
      const count = await page
        .locator(`[data-route-line-id="${route.id}"]`)
        .evaluate((line) => line.points.numberOfItems);
      assert.equal(count, route.geometry.length);
    }
    for (const route of raw.response.routes) {
      await page.locator(`[data-route-card-id="${route.id}"]`).click();
      assert.equal(
        await page
          .locator(`[data-route-line-id="${route.id}"]`)
          .getAttribute("aria-pressed"),
        "true",
      );
      const other = raw.response.routes.find((r) => r.id !== route.id);
      if (other)
        await page.locator(`[data-route-card-id="${other.id}"]`).click();
      await page.locator(`[data-route-line-id="${route.id}"]`).focus();
      await page.keyboard.press("Enter");
      assert.equal(
        await page
          .locator(`[data-route-card-id="${route.id}"]`)
          .getAttribute("aria-checked"),
        "true",
      );
      const card = page.locator(`[data-route-card-id="${route.id}"]`);
      assert(
        (await card.innerText()).includes(
          String(Math.max(1, Math.round(route.duration_sec / 60))),
        ),
      );
      assert(
        (await card.innerText()).includes(
          `${Number((route.distance_m / 1000).toFixed(1))}km`,
        ),
      );
    }
    const contract = await page.evaluate(async () => {
      const { parseRouteAnalysis, parseSavedRouteAnalysis } =
        await import("/src/api/http/contract.ts");
      const { response } = await (await fetch("/__handoff__/routes")).json();
      let liveRejects = false,
        mockRejects = false;
      try {
        parseRouteAnalysis(response);
      } catch {
        liveRejects = true;
      }
      try {
        parseSavedRouteAnalysis({ ...response, mode: "MOCK" });
      } catch {
        mockRejects = true;
      }
      return {
        liveRejects,
        mockRejects,
        savedNull: parseSavedRouteAnalysis(response).search_id === null,
      };
    });
    assert.deepEqual(contract, {
      liveRejects: true,
      mockRejects: true,
      savedNull: true,
    });
    // Probe a file that exists. A missing path may correctly return the SPA HTML.
    // Use a synthetic sentinel so this never requests a real access code or key.
    const privateRoot = path.resolve(__dirname, "../../private");
    await fs.mkdir(privateRoot, { recursive: true });
    const probeDir = await fs.mkdtemp(path.join(privateRoot, "handoff-qa-"));
    const probe = path.join(probeDir, "access-probe.txt");
    await fs.writeFile(probe, "SYNTHETIC_QA_SENTINEL_ONLY", "utf8");
    const forbidden = await page.request.get(
      origin + "/@fs/" + probe.replaceAll("\\", "/"),
    );
    assert.equal(forbidden.status(), 403);
    const dir = path.resolve(__dirname, "../../reports/handoff-ui");
    await fs.mkdir(path.join(dir, "verification"), { recursive: true });
    await page.getByRole("heading", { name: "경로 비교", exact: true }).click();
    await page.screenshot({
      path: path.join(dir, "verification/desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: path.join(dir, "verification/mobile.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(sessions, []);
    console.log(
      "PASS: saved REPLAY contract, exact geometry points, 2-way selection, units, null search ID isolation, private-file denial, desktop/mobile; provider requests=0, sessions=0 (existing font CDN allowed)",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error("Handoff UI verification failed:", error.message);
  process.exitCode = 1;
});

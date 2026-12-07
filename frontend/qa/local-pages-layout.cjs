// Ephemeral browser storage and synthetic place text; never writes user data.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "msedge",
    headless: true,
  });
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5198";
  const out = path.resolve(
    __dirname,
    "../../reports/frontend-local-pages-layout-20261105",
  );
  await fs.mkdir(out, { recursive: true });
  const results = [];
  const errors = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (["127.0.0.1", "localhost"].includes(url.hostname))
        return route.continue();
      return route.abort();
    });
    const label = "아주긴합성즐겨찾기이름".repeat(4).slice(0, 40);
    const place = {
      id: "qa-layout-place",
      name: "긴장소이름".repeat(14),
      address: "긴주소지하연결통로복합건물".repeat(12) + "Building".repeat(8),
      latitude: 37.5,
      longitude: 127,
    };
    await page.addInitScript(
      ({ label, place }) => {
        localStorage.setItem(
          "driveup.saved-places.v1.mock.normal",
          JSON.stringify({
            version: 1,
            places: [{ id: "qa-layout", label, slot: "school", place }],
          }),
        );
      },
      { label, place },
    );
    async function home() {
      await page.goto(base);
      await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    }
    async function account() {
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
    }
    async function saved() {
      await account();
      await page.getByRole("button", { name: /즐겨찾는 장소/ }).click();
      await page
        .getByRole("heading", { name: "즐겨찾는 장소", exact: true })
        .waitFor();
    }
    async function inspect(name, scopeSelector = ".local-page") {
      await page.evaluate(() => document.fonts.ready);
      if (name.includes("keyboard")) {
        const focused = page.locator("input:focus");
        await focused.scrollIntoViewIfNeeded();
        assert(
          await focused.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight;
          }),
          "focused input must remain reachable in the compressed viewport",
        );
      }
      const measured = await page.locator(scopeSelector).evaluate((scope) => {
        const box = (element) => {
          const r = element.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const visible = (element) => {
          const r = element.getBoundingClientRect();
          const s = getComputedStyle(element);
          return (
            r.width > 0 &&
            r.height > 0 &&
            s.visibility !== "hidden" &&
            s.display !== "none"
          );
        };
        const controls = [
          ...scope.querySelectorAll("button,input,select,summary"),
        ]
          .filter(visible)
          .map((element) => ({
            text:
              element.getAttribute("aria-label") || element.textContent.trim(),
            ...box(element),
          }));
        const small = controls.filter((r) => r.width < 43.5 || r.height < 43.5);
        const overflow = [...scope.querySelectorAll("*")]
          .filter(visible)
          .filter((element) => {
            const r = element.getBoundingClientRect();
            return r.left < -0.5 || r.right > innerWidth + 0.5;
          })
          .map((element) => ({
            tag: element.tagName,
            class: element.className,
            ...box(element),
          }));
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        const textBoxes = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (
            !node.textContent.trim() ||
            !visible(node.parentElement) ||
            ["OPTION", "SCRIPT", "STYLE"].includes(node.parentElement.tagName)
          )
            continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects())
            if (r.width > 0 && r.height > 0)
              textBoxes.push({
                text: node.textContent.trim().slice(0, 40),
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
              });
        }
        const overlaps = [];
        for (let i = 0; i < textBoxes.length; i++)
          for (let j = i + 1; j < textBoxes.length; j++) {
            const a = textBoxes[i],
              b = textBoxes[j];
            const w =
                Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
              h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
            if (w > 1 && h > 1) overlaps.push({ a: a.text, b: b.text, w, h });
          }
        return {
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
          overflow,
          small,
          overlaps,
        };
      });
      results.push({ name, viewport: page.viewportSize(), ...measured });
      if (/keyboard|save-320/.test(name))
        await page.screenshot({
          path: path.join(out, name + "-viewport.png"),
          fullPage: false,
        });
      await page.screenshot({
        path: path.join(out, name + ".png"),
        fullPage: true,
      });
    }
    await home();
    await saved();
    await inspect("saved-long-320");
    await page
      .getByRole("button", { name: label + " 삭제", exact: true })
      .click();
    await inspect("saved-delete-320");
    await page.getByRole("button", { name: "취소", exact: true }).click();
    await page
      .getByRole("button", { name: label + " 수정", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "저장할 이름", exact: true })
      .fill(label);
    await inspect("saved-edit-320");
    await page.setViewportSize({ width: 320, height: 280 });
    const input = page.getByRole("textbox", {
      name: "저장할 이름",
      exact: true,
    });
    await input.focus();
    await input.scrollIntoViewIfNeeded();
    await inspect("saved-keyboard-320");
    await page
      .getByRole("button", { name: "이 기기에 저장", exact: true })
      .scrollIntoViewIfNeeded();
    await page
      .getByRole("button", { name: "이 기기에 저장", exact: true })
      .click();
    await page.setViewportSize({ width: 844, height: 320 });
    await inspect("saved-landscape");
    await home();
    await account();
    await page.getByRole("button", { name: /도움말/ }).click();
    for (const summary of await page.locator(".help-questions summary").all())
      await summary.click();
    await inspect("help-landscape");
    await page.setViewportSize({ width: 320, height: 640 });
    await inspect("help-320");
    await page
      .getByRole("button", { name: "내 운전 성향 설정", exact: true })
      .click();
    const profile = ".screen-profile .screen-enter > section";
    await inspect("preferences-320", profile);
    assert(
      await page
        .locator(profile + " > header h1")
        .evaluate(
          (element) =>
            element.getBoundingClientRect().height <=
            parseFloat(getComputedStyle(element).lineHeight) * 1.1,
        ),
      "preference heading should fit on one line at 320px",
    );
    assert(
      await page
        .locator(profile + " > header > span")
        .evaluate((element) => element.getBoundingClientRect().height <= 32),
      "source badge should not split words at 320px",
    );
    const minutes = page.getByLabel("추가 허용시간(분)", { exact: true });
    for (const invalid of ["", "31", "1.5"]) {
      await minutes.fill(invalid);
      assert.equal(await minutes.getAttribute("aria-invalid"), "true");
    }
    await page.setViewportSize({ width: 320, height: 280 });
    await minutes.focus();
    await minutes.scrollIntoViewIfNeeded();
    await inspect("preferences-keyboard-320", profile);
    await page.getByRole("alert").scrollIntoViewIfNeeded();
    await minutes.fill("30");
    await page
      .getByRole("button", { name: "내 성향 저장", exact: true })
      .scrollIntoViewIfNeeded();
    await inspect("preferences-save-320", profile);
    await page.setViewportSize({ width: 844, height: 320 });
    await inspect("preferences-landscape", profile);
    await page
      .getByRole("button", { name: "내 성향 저장", exact: true })
      .click();
    await page.getByRole("heading", { name: "도움말", exact: true }).waitFor();
    await fs.writeFile(
      path.join(out, "layout-results.json"),
      JSON.stringify({ results, errors }, null, 2),
    );
    console.log(JSON.stringify({ results, errors }, null, 2));
    assert.deepEqual(errors, []);
    assert(
      results.every(
        (r) =>
          !r.horizontalOverflow &&
          !r.overflow.length &&
          !r.overlaps.length &&
          !r.small.length,
      ),
      "layout/touch defects were found; inspect layout-results.json",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

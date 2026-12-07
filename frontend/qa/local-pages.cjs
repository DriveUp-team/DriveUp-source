const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");

(async () => {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const out = path.resolve(
    __dirname,
    "../../reports/frontend-local-pages-20261105",
  );
  await fs.mkdir(out, { recursive: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    async function home() {
      await page.goto(base);
      await page.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
    }
    async function list() {
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page.getByRole("button", { name: /즐겨찾는 장소/ }).click();
      await page
        .getByRole("heading", { name: "즐겨찾는 장소", exact: true })
        .waitFor();
    }
    async function pickPlace(name) {
      await page.getByRole("textbox").fill(name);
      await page.getByRole("button", { name: "검색", exact: true }).click();
      await page
        .getByRole("list", { name: "검색 결과" })
        .getByRole("button")
        .filter({ hasText: name })
        .first()
        .click();
    }
    async function selectPlace() {
      await page
        .getByRole("button", { name: "장소 검색", exact: true })
        .click();
      await pickPlace("서울시청");
    }
    await home();
    await list();
    await page.getByRole("heading", { name: "저장한 장소가 없어요" }).waitFor();
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    await page.getByRole("button", { name: "홈", exact: true }).click();
    await page.getByRole("button", { name: "집", exact: true }).click();
    await selectPlace();
    assert.equal(
      await page.getByRole("combobox", { name: "빠른 선택" }).inputValue(),
      "home",
    );
    await page.getByRole("button", { name: "이 기기에 저장" }).click();
    await page
      .getByRole("button", { name: "집 목적지로 사용", exact: true })
      .waitFor();
    await page.screenshot({
      path: path.join(out, "saved-320.png"),
      fullPage: true,
    });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.getByRole("button", { name: "집 수정", exact: true }).click();
    await page
      .getByRole("textbox", { name: "저장할 이름" })
      .fill("자주 가는 곳");
    await page.getByRole("button", { name: "이 기기에 저장" }).click();
    await page
      .getByRole("button", { name: "자주 가는 곳 목적지로 사용" })
      .click();
    assert.match(
      await page
        .getByRole("button", { name: "목적지", exact: true })
        .innerText(),
      /서울시청/,
    );
    await home();
    await page.getByRole("button", { name: "집", exact: true }).click();
    assert.match(
      await page
        .getByRole("button", { name: "목적지", exact: true })
        .innerText(),
      /서울시청/,
    );
    await list();
    await page
      .getByRole("button", { name: "자주 가는 곳 삭제", exact: true })
      .click();
    await page.getByRole("button", { name: "취소", exact: true }).click();
    assert.equal(
      await page
        .getByRole("list", { name: "저장한 장소" })
        .getByRole("listitem")
        .count(),
      1,
    );
    await page
      .getByRole("button", { name: "자주 가는 곳 삭제", exact: true })
      .click();
    await page.getByRole("button", { name: "삭제 확인", exact: true }).click();
    await page.getByRole("heading", { name: "저장한 장소가 없어요" }).waitFor();
    await home();
    await list();
    await page.getByRole("heading", { name: "저장한 장소가 없어요" }).waitFor();
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    await page.getByRole("button", { name: /도움말/ }).click();
    await page.getByRole("heading", { name: "도움말", exact: true }).waitFor();
    await page
      .getByText("가상 이동과 실제 길안내는 무엇이 다른가요?", { exact: true })
      .click();
    await page.screenshot({
      path: path.join(out, "help-320.png"),
      fullPage: true,
    });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    await page.getByRole("button", { name: "기록", exact: true }).click();
    await page.getByRole("tab", { name: "업적", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(
      await page
        .getByRole("tab", { name: "주행 기록", exact: true })
        .getAttribute("aria-selected"),
      "true",
    );
    await page.getByRole("tabpanel", { name: "주행 기록" }).waitFor();
    await page.keyboard.press("Home");
    assert.equal(
      await page
        .getByRole("tab", { name: "업적", exact: true })
        .getAttribute("aria-selected"),
      "true",
    );
    await home();
    await page.getByRole("button", { name: "학교", exact: true }).click();
    await page.getByRole("heading", { name: "학교 장소 선택" }).waitFor();
    await page.getByRole("button", { name: "이전 화면으로" }).click();
    await page.getByRole("button", { name: "학교", exact: true }).waitFor();
    const quickSlots = [
      ["학교", "school", "서울시청"],
      ["회사", "work", "강남역"],
    ];
    for (const [label, slot, place] of quickSlots) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("heading", { name: label + " 장소 선택" }).waitFor();
      await pickPlace(place);
      assert.equal(
        await page.getByRole("combobox", { name: "빠른 선택" }).inputValue(),
        slot,
      );
      await page.getByRole("button", { name: "이 기기에 저장" }).click();
      await page
        .getByRole("button", { name: label + " 목적지로 사용" })
        .waitFor();
      await page.getByRole("button", { name: "이전 화면으로" }).click();
    }
    await home();
    await page.getByRole("button", { name: "출발지", exact: true }).click();
    await pickPlace("잠실 종합운동장");
    for (const [label, , place] of quickSlots) {
      await page.getByRole("button", { name: label, exact: true }).click();
      assert.match(
        await page
          .getByRole("button", { name: "출발지", exact: true })
          .innerText(),
        /잠실 종합운동장/,
      );
      assert.match(
        await page
          .getByRole("button", { name: "목적지", exact: true })
          .innerText(),
        new RegExp(place),
      );
    }
    // Storage failures must show an error and must not report a successful save.
    await home();
    await page.getByRole("button", { name: "집", exact: true }).click();
    await selectPlace();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("driveup.saved-places"))
          throw new DOMException(
            "Synthetic quota failure",
            "QuotaExceededError",
          );
        return original.call(this, key, value);
      };
    });
    await page.getByRole("button", { name: "이 기기에 저장" }).click();
    await page
      .getByRole("alert")
      .filter({ hasText: "저장하지 못했어요" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("heading", { name: "장소 등록", exact: true })
        .count(),
      1,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: saved places empty/add/edit/persist/direct school and work search/delete/cancel, storage failure, 320px layout, help and keyboard-accessible growth tabs; synthetic mock places only.",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

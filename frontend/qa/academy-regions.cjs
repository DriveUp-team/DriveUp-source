// Region selection through the real signed-out app entry. Location is simulated.
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const directory = require("../src/components/academy-directory.json");

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: resolve(__dirname, ".."),
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: 53152,
      strictPort: false,
      hmr: false,
      watch: null,
    },
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
  });
  try {
    for (const width of [320, 390, 820]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        geolocation: {
          latitude: 36.985866,
          longitude: 127.271109,
          accuracy: 10,
        },
        permissions: ["geolocation"],
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        route.request().url().startsWith(origin)
          ? route.continue()
          : route.abort(),
      );
      await page.goto(origin);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const count = (name) =>
        page.getByRole("heading", { name, exact: true }).waitFor();
      const picker = page.getByRole("dialog", { name: "학원 비교 지역" });
      const query = picker.getByRole("searchbox", { name: "시·군·구 검색" });
      const open = () =>
        page.getByRole("button", { name: /^학원 비교 지역 ·/ }).click();
      const choose = async (text, name) => {
        await open();
        await query.fill(text);
        await picker.getByRole("button", { name, exact: true }).click();
        await picker.waitFor({ state: "hidden" });
      };
      const schools = page.locator(".academy-cards li");

      await button("로그인 없이 시작하기").click();
      await page
        .getByRole("navigation", { name: "주요 메뉴" })
        .getByRole("button", { name: "운전면허", exact: true })
        .click();
      await count("학원 " + directory.schools.length + "곳");
      await page.getByRole("button", { name: "학원 비교 지역 · 전국", exact: true }).waitFor();
      await choose("안성", "경기도 안성시");
      await count("학원 2곳");
      await page
        .locator(".academy-row")
        .filter({ hasText: "안성신진" })
        .click();
      await page
        .getByRole("link", { name: "031-674-5454", exact: true })
        .waitFor();

      await choose("평택", "경기도 평택시");
      await count("학원 6곳");
      assert.equal(await schools.count(), 6);
      assert.match(await schools.first().innerText(), /중앙[\s\S]*839,996/);
      await page
        .getByRole("group", { name: "평택시 전체 학원 위치" })
        .waitFor();
      assert.equal(
        await schools.filter({ hasText: "노루댕이1길 18-5" }).count(),
        1,
      );

      await choose("가평군", "경기도 가평군");
      await count("학원 2곳");
      assert.match(await schools.first().innerText(), /우리/);

      await open();
      await query.fill("고성");
      assert.equal(
        await picker.getByRole("button", { name: /고성군$/ }).count(),
        2,
      );
      await picker
        .getByRole("button", { name: "경상남도 고성군", exact: true })
        .click();
      await page
        .getByText("경상남도 고성군 공시에 등록된 학원이 없어요.", {
          exact: true,
        })
        .waitFor();

      await choose("서울 강서", "서울특별시 강서구");
      await count("학원 1곳");
      assert.match(await schools.first().innerText(), /845,000/);
      await choose("서귀포", "제주특별자치도 서귀포시");
      await count("학원 3곳");
      assert.match(await schools.last().innerText(), /수강료 미공시/);

      await open();
      const provinces = picker.getByRole("combobox", { name: "시·도" });
      await provinces.click();
      await picker.getByRole("option", { name: "경기도", exact: true }).click();
      assert.equal(await provinces.innerText(), "경기도");
      await provinces.press("ArrowDown");
      await provinces.press("Escape");
      assert.equal(await provinces.getAttribute("aria-expanded"), "false");
      assert.equal(await picker.isVisible(), true);
      await query.fill("부산 기장");
      await picker.getByText("일치하는 지역이 없어요.").waitFor();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      await open();
      await button("내 주변 20km").click();
      await page
        .getByText("전국 공시 학원 중 위치가 확인된 곳을 직선거리로 찾았어요.")
        .waitFor();
      const sort = page.getByRole("combobox", { name: "학원 정렬" });
      await sort.click();
      await page
        .getByRole("option", { name: "가까운 순", exact: true })
        .click();
      assert.equal(await sort.innerText(), "가까운 순");
      assert.match(await schools.first().innerText(), /안성신진/);

      // The scope is a result in its own right, independent of the province filter.
      await open();
      assert.equal(
        await picker.getByRole("combobox", { name: "시·도" }).innerText(),
        "모든 시·도",
      );
      assert.equal(
        await picker
          .getByLabel("지역 검색 결과")
          .getByRole("button")
          .first()
          .innerText(),
        "전국",
      );
      assert.equal(
        await picker
          .getByRole("button", { name: "내 주변 20km" })
          .getAttribute("aria-pressed"),
        "true",
      );
      await query.fill("전국");
      assert.equal(
        await picker.getByLabel("지역 검색 결과").getByRole("button").count(),
        1,
      );
      await picker.getByRole("button", { name: "전국", exact: true }).click();
      await count("학원 " + directory.schools.length + "곳");
      await page
        .getByRole("button", { name: "학원 비교 지역 · 전국", exact: true })
        .waitFor();
      assert.equal(await sort.innerText(), "수강료 낮은 순");
      for (const [index, label] of [
        [5, "2종 자동"],
        [6, "1종 자동"],
        [7, "1종 수동"],
      ]) {
        await button(label).click();
        const expected = [...directory.schools]
          .sort(
            (a, b) =>
              (a[index] ?? Infinity) - (b[index] ?? Infinity) ||
              a[2].localeCompare(b[2], "ko"),
          )
          .map((row) => [
            row[1] + "-" + row[0],
            row[index] == null
              ? "수강료 미공시"
              : row[index].toLocaleString("ko-KR") + "원",
          ]);
        const actual = await page
          .locator(".academy-row")
          .evaluateAll((items) =>
            items.map((row) => [
              row.getAttribute("aria-controls").replace("academy-info-", ""),
              row.querySelector(".academy-fee").textContent.trim(),
            ]),
          );
        assert.deepEqual(actual, expected);
      }
      await button("2종 자동").click();
      await open();
      assert.equal(
        await picker
          .getByRole("button", { name: "전국", exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
      await query.fill("평택");
      await picker
        .getByRole("button", { name: "경기도 평택시", exact: true })
        .waitFor();
      assert.equal(
        await picker.getByRole("button", { name: "전국", exact: true }).count(),
        0,
      );
      await page.keyboard.press("Escape");

      if (process.env.DRIVEUP_ACADEMY_EVIDENCE && width === 390) {
        await choose("평택", "경기도 평택시");
        await page.screenshot({
          path: resolve(
            process.env.DRIVEUP_ACADEMY_EVIDENCE,
            "academy-pyeongtaek.png",
          ),
        });
        await open();
        await query.fill("고성");
        await page.screenshot({
          path: resolve(
            process.env.DRIVEUP_ACADEMY_EVIDENCE,
            "academy-region-search.png",
          ),
        });
        await page.keyboard.press("Escape");
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        `PASS ${width}px: city, county, district, duplicate name, missing fee, distance, nationwide three-course prices and dialog`,
      );
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const directory = require("../src/components/academy-directory.json");
const coordinates = require("../src/components/academy-locations.json");

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: resolve(__dirname, ".."),
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: 53150,
      strictPort: false,
      hmr: false,
      watch: null,
    },
  });
  await server.listen();
  const url = "http://127.0.0.1:" + server.httpServer.address().port;
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      permissions: ["geolocation"],
      hasTouch: true,
    });
    const errors = [];
    const vectorResponses = new Set();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (
        response.ok() &&
        /\.pbf(?:\?|$)/.test(response.url()) &&
        !response.url().includes("/fonts/")
      ) {
        vectorResponses.add(response.url());
      }
    });
    await page.goto(url);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("로그인 없이 시작하기").click();
    await button("운전면허").click();
    const picker = page.getByRole("dialog", { name: "학원 비교 지역" });
    const open = () =>
      page.getByRole("button", { name: /^학원 비교 지역 ·/ }).click();
    async function region(query, name) {
      await open();
      await picker.getByRole("searchbox").fill(query);
      await button(name).click();
    }
    const map = page.locator(".academy-map");
    const rows = page.locator(".academy-cards li");
    const pins = page.locator(".academy-map-pin");

    const clusters = page.locator(".academy-map-cluster");
    const clusterSizes = () =>
      clusters.evaluateAll((markers) =>
        markers.map((marker) => Number(marker.textContent)),
      );
    const mappedCount = async () =>
      (await pins.count()) +
      (await clusterSizes()).reduce((total, count) => total + count, 0);

    await page.getByRole("button", { name: "학원 비교 지역 · 전국", exact: true }).waitFor();
    const mappedNational = directory.schools.filter(
      ([serial, code]) => coordinates.locations[code + "-" + serial],
    ).length;
    assert.equal(
      mappedNational,
      directory.schools.length,
      "Every school in the current fee directory has a map destination",
    );
    await clusters.first().waitFor({ timeout: 20000 });
    await page.waitForFunction((count) => {
      const clusters = [...document.querySelectorAll(".academy-map-cluster")];
      const individual = document.querySelectorAll(".academy-map-pin").length;
      return (
        individual +
          clusters.reduce((n, button) => n + Number(button.textContent), 0) ===
        count
      );
    }, mappedNational);
    assert.equal(await rows.count(), directory.schools.length);
    assert.equal(
      await page.getByText(/곳은 주소만 확인할 수 있어요/).count(),
      0,
    );

    await region("경기도", "경기도 전체");
    const gyeonggi = directory.schools.filter(([, code]) =>
      code.startsWith("41"),
    );
    await page
      .getByRole("heading", { name: "학원 " + gyeonggi.length + "곳" })
      .waitFor();
    await clusters.first().waitFor({ timeout: 20000 });
    const mappedGyeonggi = gyeonggi.filter(
      ([serial, code]) => coordinates.locations[code + "-" + serial],
    ).length;
    assert.equal(await mappedCount(), mappedGyeonggi);
    const scroller = page.locator(".academy-sheet");
    async function scrollList(top) {
      await scroller.evaluate(async (element, top) => {
        element.scrollTop = top;
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      }, top);
    }
    async function exposedAt(offset) {
      return map.evaluate((el, offset) => {
        const rect = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.top + offset),
        );
      }, offset);
    }
    const initialMap = await map.boundingBox();
    const initialList = await page.locator(".academy-sheet-body").boundingBox();
    const frame = await page.locator(".academy-viewport").boundingBox();
    assert.ok(Math.abs(frame.height / 2 - initialMap.height) <= 1);
    assert.ok(Math.abs(initialList.y - initialMap.y - initialMap.height) <= 1);
    assert.equal(await exposedAt(initialMap.height - 2), true);
    const controls = page.locator(".academy-list-controls");
    const initialControls = await controls.boundingBox();
    assert.ok(Math.abs(initialControls.y - initialMap.y - initialMap.height) <= 2);
    await scrollList(1400);
    assert.equal(await exposedAt(2), false);
    assert.deepEqual(await map.boundingBox(), initialMap);
    const pinned = await controls.boundingBox();
    assert.ok(Math.abs(pinned.y - frame.y) <= 1);
    assert.equal(pinned.height, initialControls.height);
    async function choosePinnedCourse(name) {
      const control = controls.getByRole("button", { name, exact: true });
      const bounds = await control.boundingBox();
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      assert.equal(await control.getAttribute("aria-pressed"), "true");
    }
    await choosePinnedCourse("1종 자동");
    await choosePinnedCourse("2종 자동");
    const depth = await scroller.evaluate(element => element.scrollTop);
    await scrollList(depth - 12);
    assert.equal(await exposedAt(4), true);
    assert.equal(await exposedAt(24), false);
    assert.ok(Math.abs((await controls.boundingBox()).y - (frame.y + 12)) <= 2);
    await scrollList(depth - 12 - Math.ceil(initialMap.height));
    assert.equal(await exposedAt(initialMap.height - 2), true);
    assert.ok(await scroller.evaluate((element) => element.scrollTop > 0));
    await scrollList(0);
    const biggestCluster = Math.max(...(await clusterSizes()));
    await page
      .getByRole("button", {
        name: "학원 " + biggestCluster + "곳 지도 확대",
        exact: true,
      })
      .first()
      .click();
    await page.waitForFunction((initial) => {
      const groups = [...document.querySelectorAll(".academy-map-cluster")];
      return groups.every((group) => Number(group.textContent) < initial);
    }, biggestCluster);
    assert.equal(await mappedCount(), mappedGyeonggi);
    await scrollList(0);
    console.log(
      "PASS dense province: 1:1 map, directional scroll at depth, stable camera bounds, clustered markers and zoom expansion",
    );

    await region("서울 강서", "서울특별시 강서구");
    const firstPin = pins.first();
    await firstPin.waitFor({ timeout: 20000 });
    await firstPin.click();
    assert.equal(await firstPin.getAttribute("aria-pressed"), "true");
    const selection = map.locator("[data-academy-selection]");
    async function checkSelectionDisplay(pin) {
      await selection.waitFor({ state: "attached" });
      if (
        await pin.evaluate((button) =>
          button.classList.contains("academy-map-balloon"),
        )
      ) {
        assert.equal(await map.locator(".academy-map-school").count(), 0);
        assert.ok(
          await selection.evaluate((el) => el.classList.contains("sr-only")),
        );
      } else {
        await map.locator(".academy-map-school").waitFor();
      }
    }
    await checkSelectionDisplay(firstPin);
    assert.ok((await selection.innerText()).startsWith("서울"));
    assert.equal(await selection.locator("strong").innerText(), "845,000원");
    assert.equal(await firstPin.locator("span").innerText(), "서울");
    assert.equal(await firstPin.locator("strong").innerText(), "845,000원");
    await page.getByRole("tab", { name: "학과시험 문제집" }).click();
    await page.getByRole("heading", { name: "문제집 선택" }).waitFor();
    await page.getByRole("tab", { name: "운전학원 비교" }).click();
    await map
      .locator(".academy-map-balloon")
      .first()
      .waitFor({ timeout: 20000 });
    await checkSelectionDisplay(firstPin);
    // A far-away individual pin has no text. Keep its selected school and fee
    // accessible on the map until zooming back in brings the speech bubble back.
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (
      let steps = 0;
      steps < 6 && (await map.locator(".academy-map-balloon").count());
      steps++
    ) {
      await map.locator(".maplibregl-ctrl-zoom-out").click();
    }
    await map.locator(".academy-map-pin:not(.academy-map-balloon)").waitFor();
    await checkSelectionDisplay(firstPin);
    await map.locator(".academy-map-school").waitFor();
    for (
      let steps = 0;
      steps < 6 && !(await map.locator(".academy-map-balloon").count());
      steps++
    ) {
      await map.locator(".maplibregl-ctrl-zoom-in").click();
    }
    await map.locator(".academy-map-balloon").waitFor();
    await checkSelectionDisplay(firstPin);
    assert.equal(await rows.locator(".academy-contact:visible").count(), 0);
    assert.equal(await rows.count(), 1);
    assert.ok(await map.locator(".maplibregl-canvas").isVisible());
    const attribution = map.locator(".maplibregl-ctrl-attrib");
    await attribution.waitFor();
    assert.match(await attribution.textContent(), /OpenStreetMap/);
    await region("서귀포", "제주특별자치도 서귀포시");
    await page.getByRole("heading", { name: "학원 3곳" }).waitFor();
    const seasidePin = pins.first();
    await seasidePin.tap({ trial: true });
    assert.ok((await pins.count()) >= 2);
    const pinGeometry = () =>
      pins.evaluateAll((buttons) =>
        buttons.map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return [x, y, width, height, button.parentElement.style.transform];
        }),
      );
    const originalGeometry = await pinGeometry();
    const pinBox = await seasidePin.boundingBox();
    const x = pinBox.x + pinBox.width / 2;
    const y = pinBox.y + pinBox.height / 2;
    const canvasContainer = map.locator(".maplibregl-canvas-container");
    await canvasContainer.evaluate((canvas) => {
      canvas.dataset.markerGestureCount = "0";
      for (const name of [
        "mousedown",
        "touchstart",
        "touchend",
        "click",
        "dblclick",
      ]) {
        canvas.addEventListener(name, () => {
          canvas.dataset.markerGestureCount = String(
            Number(canvas.dataset.markerGestureCount) + 1,
          );
        });
      }
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    assert.deepEqual(await pinGeometry(), originalGeometry);
    await page.mouse.up();
    await checkSelectionDisplay(seasidePin);
    assert.equal(await rows.locator(".academy-contact:visible").count(), 0);
    await page.touchscreen.tap(x, y);
    await page.touchscreen.tap(x, y);
    await checkSelectionDisplay(seasidePin);
    assert.deepEqual(await pinGeometry(), originalGeometry);
    assert.equal(
      await canvasContainer.getAttribute("data-marker-gesture-count"),
      "0",
    );
    assert.equal(await rows.locator(".academy-contact:visible").count(), 0);
    console.log(
      "PASS individual pins select details without moving markers or forwarding map gestures",
    );

    await region("문경", "경상북도 문경시");
    await page.getByRole("heading", { name: "학원 2곳" }).waitFor();
    const schoolRow = (id) =>
      rows.locator(`[aria-controls="academy-info-${id}"]`);
    async function assertMapCenteredOn(name) {
      await page.waitForFunction((name) => {
        const pin = document.querySelector(
          '.academy-map-pin[aria-pressed="true"]',
        );
        const canvas = document.querySelector(".academy-map-canvas");
        if (
          pin?.getAttribute("aria-label") !== name + " 지도에서 선택" ||
          !canvas
        )
          return false;
        const box = pin.getBoundingClientRect();
        const frame = canvas.getBoundingClientRect();
        const centerX = frame.left + frame.width / 2;
        const centerY = frame.top + frame.height / 2;
        // The bottom tip of the speech bubble points at the geographic coordinate.
        return (
          pin.classList.contains("academy-map-balloon") &&
          canvas.contains(document.elementFromPoint(centerX, centerY)) &&
          Math.abs(box.left + box.width / 2 - centerX) <= 14 &&
          Math.abs(box.bottom + 5 - centerY) <= 14
        );
      }, name);
      assert.ok((await selection.innerText()).startsWith(name));
      assert.equal(
        await page.getByText("지도 위치 미확인", { exact: true }).count(),
        0,
      );
    }
    const mungyeong = schoolRow("47280-301");
    const yeonggang = schoolRow("47280-281");
    assert.match(
      await mungyeong.locator(".academy-address").innerText(),
      /유곡불정로\s*187-7/,
    );
    assert.match(
      await yeonggang.locator(".academy-address").innerText(),
      /중앙로\s*360-8/,
    );
    await mungyeong.tap();
    await assertMapCenteredOn("문경");
    await yeonggang.tap();
    await assertMapCenteredOn("영강");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await mungyeong.tap();
    await yeonggang.tap();
    await assertMapCenteredOn("영강");
    console.log(
      "PASS Mungyeong and Yeonggang cards center their own map pins, including rapid selection",
    );

    await region("경남 고성", "경상남도 고성군");
    await page
      .getByText("경상남도 고성군 공시에 등록된 학원이 없어요.")
      .waitFor();
    assert.equal(await map.count(), 0);

    function metres(point, [lon, lat]) {
      const r = Math.PI / 180;
      return (
        2 *
        6371000 *
        Math.asin(
          Math.sqrt(
            Math.sin(((lat - point.latitude) * r) / 2) ** 2 +
              Math.cos(lat * r) *
                Math.cos(point.latitude * r) *
                Math.sin(((lon - point.longitude) * r) / 2) ** 2,
          ),
        )
      );
    }
    for (const point of [
      { latitude: 37.557, longitude: 126.829 },
      { latitude: 35.1587, longitude: 129.1604 },
      { latitude: 33.459, longitude: 126.487 },
      { latitude: 36.617, longitude: 128.18 },
      { latitude: 37.46, longitude: 130.9 },
    ]) {
      const expected = directory.schools.filter(([serial, code]) => {
        const pointOfSchool = coordinates.locations[code + "-" + serial];
        return pointOfSchool && metres(point, pointOfSchool) <= 20000;
      });
      await page.context().setGeolocation({ ...point, accuracy: 10 });
      await open();
      await button("내 주변 20km").click();
      await page
        .getByRole("heading", { name: "학원 " + expected.length + "곳" })
        .waitFor();
      await page.locator(".academy-map-origin").waitFor({ timeout: 20000 });
      assert.equal(await rows.count(), expected.length);
      assert.equal(await mappedCount(), expected.length);
      if (point.longitude === 128.18) {
        assert.equal(await mungyeong.count(), 1);
        assert.equal(await yeonggang.count(), 1);
      }
      await page.getByRole("combobox", { name: "학원 정렬" }).click();
      await page
        .getByRole("option", { name: "가까운 순", exact: true })
        .click();
      const distances = (await rows.allTextContents()).map((text) =>
        Number(text.match(/직선 ([\d.]+)km/)[1]),
      );
      assert.deepEqual(
        distances,
        distances.slice().sort((a, b) => a - b),
      );
      assert.ok(distances.every((distance) => distance <= 20));
      if (point.longitude === 126.829)
        assert.ok(
          new Set(expected.map(([, code]) => code.slice(0, 2))).size > 1,
        );
      if (point.longitude === 130.9)
        await page
          .getByText("반경 20km 안에 거리 확인이 가능한 학원이 없어요.")
          .waitFor();
    }
    assert.ok(
      vectorResponses.size > 0,
      "A real basemap vector tile should load",
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS regional pins, real OSM basemap, marker selection and five simulated geolocation cases",
    );

    const offline = await browser.newPage({
      viewport: { width: 320, height: 700 },
    });
    await offline.route("https://tiles.openfreemap.org/**", (route) =>
      route.abort(),
    );
    await offline.goto(url);
    await offline.getByRole("button", { name: "로그인 없이 시작하기" }).click();
    await offline
      .getByRole("button", { name: "운전면허", exact: true })
      .click();
    await offline
      .getByText(
        "지도를 불러오지 못했어요. 아래 목록에서 주소를 확인할 수 있어요.",
      )
      .waitFor({ timeout: 20000 });
    await offline.getByRole("heading", { name: "학원 " + directory.schools.length + "곳" }).waitFor();
    console.log(
      "PASS location-address list remains available when the basemap fails",
    );
  } finally {
    await browser.close();
    await server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Exercise foreground device fixes with synthetic geolocation and a Kakao JS SDK double.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: path.resolve(__dirname, ".."),
    logLevel: "error",
    define: {
      "import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY":
        JSON.stringify("qa-device-marker"),
    },
    server: {
      host: "127.0.0.1",
      port: 5802,
      strictPort: false,
      hmr: false,
      watch: null,
    },
  });
  await server.listen();
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chromium",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      permissions: ["geolocation"],
    });
    await page.addInitScript(() => {
      const state = (window.testHome = {
        point: {
          latitude: 37.5,
          longitude: 127.1,
          accuracy: 15,
          heading: null,
        },
        camera: [],
        disposed: 0,
      });
      const position = () => ({ coords: state.point, timestamp: Date.now() });
      Object.defineProperty(navigator, "geolocation", {
        value: {
          getCurrentPosition: (success) => {
            state.supplyFirst = () => success(position());
          },
          watchPosition: (success) => {
            state.emit = () => success(position());
            return 24;
          },
          clearWatch: () => {
            state.disposed++;
          },
        },
      });
    });
    await page.route("**/v2/maps/sdk.js?**", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `
      (() => {class LatLng { constructor(lat,lng){ this.lat=lat; this.lng=lng; } }
      class LatLngBounds { constructor(){this.points=[];} extend(p){this.points.push(p);} isEmpty(){return !this.points.length;} }
      class Map { constructor(node){this.node=node;} relayout(){} setBounds(){window.testHome.camera.push("fit");} setCenter(p){window.testHome.camera.push("center");} }
      class CustomOverlay { constructor(o){this.content=o.content;this.content.dataset.syntheticPosition=[o.position.lat,o.position.lng].join(",");this.setMap(o.map);}
        setMap(m){if(m)m.node.append(this.content);else this.content.remove();} }
      window.kakao={maps:{LatLng,LatLngBounds,Map,CustomOverlay,load:cb=>cb(),event:{addListener:(_,n,f)=>{if(n==="tilesloaded")queueMicrotask(f);},removeListener:()=>{}}}};})();
    `,
      }),
    );
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page
      .getByRole("button", { name: "로그인 없이 시작하기", exact: true })
      .click();
    const dot = page.locator(".home-map .driveup-location-marker");
    await page.locator(".home-map [data-map-state=tiles-loaded]").waitFor();
    await page.waitForFunction(
      () => typeof window.testHome.supplyFirst === "function",
    );
    assert.equal(await dot.count(), 0, "No marker before a valid device fix");
    await page.evaluate(() => window.testHome.supplyFirst());
    await dot.waitFor();
    const appearance = await dot.evaluate((el) => {
      const style = getComputedStyle(el.querySelector(".driveup-location-dot"));
      return {
        diameter: parseFloat(style.width),
        height: parseFloat(style.height),
        color: style.backgroundColor,
        border: style.borderTopColor,
        text: el.textContent.trim(),
      };
    });
    assert.deepEqual(appearance, {
      diameter: 14,
      height: 14,
      color: "rgb(26, 115, 232)",
      border: "rgb(255, 255, 255)",
      text: "",
    });
    assert.equal(
      await dot.getAttribute("data-synthetic-position"),
      "37.5,127.1",
    );
    assert.equal(await dot.locator(".driveup-location-caption").count(), 0);
    assert.equal(await dot.locator(".driveup-location-bearing").count(), 0);
    await page.waitForFunction(
      () => typeof window.testHome.emit === "function",
    );
    await page.waitForTimeout(250);
    const moves = await page.evaluate(() => window.testHome.camera.length);
    await page.evaluate(() => {
      window.testHome.point = {
        latitude: 37.51,
        longitude: 127.12,
        accuracy: 8,
        heading: 90,
      };
      window.testHome.emit();
    });
    await page.waitForFunction(
      () =>
        document.querySelector(".driveup-location-marker")?.dataset
          .syntheticPosition === "37.51,127.12",
    );
    assert.equal(
      await dot
        .locator(".driveup-location-bearing")
        .evaluate((e) => e.style.transform),
      "rotate(90deg)",
    );
    const fan = await dot.locator(".driveup-location-bearing").evaluate((e) => {
      const shape = getComputedStyle(e);
      const bounds = e.getBoundingClientRect();
      const origin = e
        .closest(".driveup-location-marker")
        .getBoundingClientRect();
      return {
        sector: shape.backgroundImage.includes("conic-gradient"),
        outer: bounds.width > origin.width,
        centered:
          Math.abs(
            bounds.left + bounds.width / 2 - (origin.left + origin.width / 2),
          ) < 1 &&
          Math.abs(
            bounds.top + bounds.height / 2 - (origin.top + origin.height / 2),
          ) < 1,
      };
    });
    assert.deepEqual(fan, { sector: true, outer: true, centered: true });
    assert.equal(
      await page.evaluate(() => window.testHome.camera.length),
      moves,
    );
    await page.evaluate(() => {
      window.testHome.point.heading = null;
      window.testHome.emit();
    });
    await dot
      .locator(".driveup-location-bearing")
      .waitFor({ state: "detached" });
    await page.evaluate(() => {
      window.testHome.point.accuracy = 450;
      window.testHome.emit();
    });
    await dot.waitFor({ state: "detached" });
    await page.evaluate(() => {
      window.testHome.point.accuracy = 8;
      window.testHome.emit();
    });
    await dot.waitFor();
    assert.equal(await dot.locator(".driveup-location-bearing").count(), 0);
    await page
      .getByRole("navigation", { name: "주요 메뉴" })
      .getByRole("button", { name: "기록", exact: true })
      .click();
    await page.waitForFunction(() => window.testHome.disposed > 0);
    assert.equal(await page.locator(".home-map").count(), 0);

    const flags = await page.evaluate(async () => {
      const { nativeRoutePayload } = await import("/src/map/nativeRoutes.ts");
      const fix = {
        id: "android-current-location-qa",
        name: "현재 위치",
        address: "",
        latitude: 37.5,
        longitude: 127.1,
        deviceHeading: 90,
      };
      const base = {
        origin: fix,
        destination: null,
        routes: [],
        selectedRouteId: null,
      };
      const flags = (p) => [
        p.homeLocation ?? false,
        p.originFromDevice ?? false,
        p.originHeading ?? null,
        p.origin !== null,
      ];
      return [
        flags(nativeRoutePayload({ ...base, homeLocation: true }, "owner", 1)),
        flags(nativeRoutePayload({ ...base, comparison: true }, "owner", 1)),
        flags(nativeRoutePayload({ ...base, navigation: true }, "owner", 1)),
        flags(
          nativeRoutePayload(
            { ...base, homeLocation: true, origin: { ...fix, id: "p1" } },
            "owner",
            1,
          ),
        ),
      ];
    });
    assert.deepEqual(flags, [
      [true, true, 90, true],
      [false, true, 90, true],
      [false, false, null, false],
      [false, false, null, true],
    ]);
    console.log(
      "PASS compact blue home dot only after a valid fix, no visible label, GPS update, optional heading fan and independent camera, watch teardown, native home/compare/guidance contract",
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

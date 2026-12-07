const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

// Layout-only synthetic input; the native bridge and saved route response stay local.
const origin = { latitude: 37, longitude: 127 };
const destination = { latitude: 37.01, longitude: 127.01 };
const fixture = {
  request: { origin, destination },
  response: {
    mode: "REPLAY",
    status: "OK",
    search_id: null,
    fastest_route_id: "r",
    recommended_route_id: "r",
    reason: "합성 레이아웃 검사",
    warnings: [],
    routes: [
      {
        id: "r",
        duration_sec: 3600,
        distance_m: 99999,
        left_turns: 11,
        uturns: 2,
        right_turns: 15,
        congestion: null,
        burden_score: null,
        geometry: [origin, destination],
      },
    ],
  },
};
(async () => {
  const base = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
  const out = path.resolve(__dirname, "../../data/private/guidance-layout");
  await fs.mkdir(out, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const issues = [],
    errors = [],
    screenshots = [];
  try {
    const context = await browser.newContext();
    await context.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/__handoff__/routes")
        return r.fulfill({ json: fixture });
      if (u.origin === new URL(base).origin) return r.continue();
      if (u.hostname !== "appassets.androidplatform.net") return r.abort();
      return r.fulfill({
        response: await context.request.get(base + u.pathname + u.search),
      });
    });
    await context.addInitScript((savedInput) => {
      window.__layout = { sequence: 1, error: false, calls: [] };
      const bridge = (window.DriveUpNative = {
        onmessage: null,
        postMessage(text) {
          const m = JSON.parse(text),
            qa = window.__layout;
          qa.calls.push(m);
          const data = m.action.startsWith("guidance.preview.")
            ? {
                token: "qa-token",
                search_id: "s",
                route_id: "r",
                route_version: 1,
                sequence: ++qa.sequence,
                location_source: "REPLAY",
                state: "RUNNING",
                detail: "합성 레이아웃 검사",
                progress: 0.25,
                remaining_geometry_m: 999999,
                eta_sec: null,
                position: {
                  latitude: 37.002,
                  longitude: 127,
                  heading: 90,
                  moving: true,
                },
                next_guide: {
                  id: "g",
                  text: "앞 교차로에서 좌회전한 뒤 어린이보호구역과 지하차도 갈림길에서 목적지 방향의 오른쪽 도로로 천천히 진입해 주세요",
                  distance_m: 140,
                  type: 1,
                },
                voice: {
                  ready: true,
                  muted: false,
                  status:
                    "저장 경로 안내 문구를 확인하고 있어요. 실제 음성 출력은 연결하지 않은 합성 검사입니다.",
                },
              }
            : m.action === "handoff.routes"
              ? savedInput
              : { accepted: true };
          queueMicrotask(() =>
            bridge.onmessage?.({
              data: JSON.stringify({
                id: m.id,
                ok: !(qa.error && m.action === "guidance.preview.status"),
                data,
                error:
                  "안내 연결을 확인하지 못했어요. 네트워크와 기기 위치 설정을 확인한 다음 연결 다시 확인 버튼을 눌러 주세요. 이전 안내는 중지된 상태예요.",
              }),
            }),
          );
        },
      });
    }, fixture);
    const page = await context.newPage();
    page.on("pageerror", (e) => {
      if (!errors.includes(e.message)) errors.push(e.message);
    });
    async function inspect(label, navigation = true) {
      const result = await page.evaluate((navigation) => {
        const rect = (e) => {
          const r = e.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          };
        };
        const overlap = (a, b) =>
          a &&
          b &&
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        const find = (s) => {
          const e = document.querySelector(s);
          return e && rect(e);
        };
        const top = find(".guidance-top"),
          controls = find(".guidance-controls"),
          chick = find(".chick-marker"),
          copy = find(".guidance-placeholder-copy"),
          placeholder = find(".guidance-map-placeholder");
        const small = [
          ...document.querySelectorAll("button, summary, input[type=range]"),
        ]
          .filter(
            (e) =>
              e.getClientRects().length &&
              !e.closest("details:not([open]) fieldset"),
          )
          .map((e) => ({
            text: e.getAttribute("aria-label") || e.textContent.trim(),
            ...rect(e),
          }))
          .filter((r) => r.width < 43.5 || r.height < 43.5);
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          small,
          panelOverlap: navigation && overlap(top, controls),
          chickOverlap:
            navigation && (overlap(chick, top) || overlap(chick, controls)),
          copyOutside:
            copy &&
            copy.height > 0 &&
            placeholder &&
            (copy.bottom > placeholder.bottom + 1 ||
              copy.top < placeholder.top - 1),
          copyChickOverlap: copy && copy.height > 0 && overlap(copy, chick),
          top,
          controls,
          chick,
          copy,
          placeholder,
        };
      }, navigation);
      const faults = [];
      if (result.overflow) faults.push("horizontal overflow");
      if (result.small.length)
        faults.push(
          "touch targets below44px: " +
            result.small
              .map((x) => `${x.text} ${x.width}x${x.height}`)
              .join(", "),
        );
      for (const key of [
        "panelOverlap",
        "chickOverlap",
        "copyOutside",
        "copyChickOverlap",
      ])
        if (result[key]) faults.push(key);
      if (faults.length) issues.push({ label, faults, bounds: result });
      const file = path.join(out, label + ".png");
      await page.screenshot({ path: file, fullPage: true });
      screenshots.push(file);
    }
    for (const [width, height] of [
      [320, 640],
      [390, 700],
      [844, 340],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(base + "/qa/handoff-routes.html");
      await page.getByRole("radio").waitFor();
      await inspect(`saved-${width}x${height}`, false);
      await page
        .getByRole("button", { name: "안내 화면 미리보기", exact: true })
        .click();
      await page.getByText("시연 상태 설정", { exact: true }).click();
      await page
        .getByRole("button", { name: "연결 실패", exact: true })
        .click();
      await inspect(`preview-error-${width}x${height}`);
      await page
        .getByRole("button", { name: "안내 종료", exact: true })
        .scrollIntoViewIfNeeded();
      assert(
        await page
          .getByRole("button", { name: "안내 종료", exact: true })
          .isVisible(),
      );
      await page
        .getByRole("button", { name: "안내 종료", exact: true })
        .click({ trial: true });
      await page.goto(
        "https://appassets.androidplatform.net/qa/handoff-routes.html?native=1&navigation=1",
      );
      await page.getByText("시연 상태 설정", { exact: true }).click();
      await page
        .getByRole("button", { name: "연결 실패", exact: true })
        .click();
      await inspect(`native-preview-error-${width}x${height}`);
      await page
        .getByRole("button", { name: "안내 종료", exact: true })
        .click({ trial: true });
      await page.goto(
        "https://appassets.androidplatform.net/qa/native-guidance-fixture.html?native=1",
      );
      await page.getByRole("heading", { name: /앞 교차로/ }).waitFor();
      await inspect(`native-long-${width}x${height}`);
      await page
        .getByRole("button", { name: "중지", exact: true })
        .scrollIntoViewIfNeeded();
      assert(
        await page
          .getByRole("button", { name: "중지", exact: true })
          .isVisible(),
      );
      await page
        .getByRole("button", { name: "중지", exact: true })
        .click({ trial: true });
      await page.evaluate(() => (window.__layout.error = true));
      await page
        .getByRole("heading", { name: "안내 연결 확인 필요", exact: true })
        .waitFor();
      await inspect(`native-error-${width}x${height}`);
      await page
        .getByRole("button", { name: "연결 다시 확인", exact: true })
        .scrollIntoViewIfNeeded();
      assert(
        await page
          .getByRole("button", { name: "연결 다시 확인", exact: true })
          .isVisible(),
      );
      await page
        .getByRole("button", { name: "연결 다시 확인", exact: true })
        .click({ trial: true });
    }
    await fs.writeFile(
      path.join(out, "result.json"),
      JSON.stringify({ issues, errors, screenshots }, null, 2),
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(
      issues,
      [],
      JSON.stringify(
        issues.map(({ label, faults }) => ({ label, faults })),
        null,
        2,
      ),
    );
    console.log(
      "PASS: saved comparison, expanded replay/error, native long guidance/error at320x640,390x700,844x340; no overlap, overflow or targets below44px (local fixture/native bridge double only)",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

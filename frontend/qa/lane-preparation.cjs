// Synthetic lane evidence/locations and a silent speech double. No provider calls.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

// Optional local captures are read only, never printed, bundled, or served by Vite.
function privateProviderInstructions() {
  const catalogue = process.env.DRIVEUP_PRIVATE_LANE_CATALOGUE;
  if (!catalogue) return [];
  const root = fs.realpathSync(path.dirname(catalogue));
  const bytes = fs.readFileSync(catalogue);
  const files = new Set();
  for (const sample of JSON.parse(bytes).samples)
    for (const capture of sample.captures) {
      const file = fs.realpathSync(path.resolve(root, capture.path));
      assert.ok(
        file.startsWith(root + path.sep),
        "capture must stay in the private catalogue directory",
      );
      files.add(file);
    }
  const records = new Map();
  for (const file of files) {
    const before = fs.readFileSync(file);
    for (const route of JSON.parse(before).routes ?? []) {
      if (route.result_code !== 0) continue;
      for (const section of route.sections ?? [])
        for (const guide of section.guides ?? [])
          if (
            Number.isInteger(guide.type) &&
            ![100, 101, 1000].includes(guide.type) &&
            typeof guide.guidance === "string" &&
            /차(?:로|선)/.test(guide.guidance.replace(/교차로/g, ""))
          )
            records.set(guide.guidance, {
              text: guide.guidance,
              type: guide.type,
            });
    }
    assert.ok(
      before.equals(fs.readFileSync(file)),
      "capture changed while reading",
    );
  }
  assert.ok(
    bytes.equals(fs.readFileSync(catalogue)),
    "catalogue changed while reading",
  );
  return [...records.values()];
}

async function main() {
  const providerRecords = privateProviderInstructions();
  const { createServer } = await import("vite");
  const server = await createServer({
    server: { host: "127.0.0.1", port: 18621, strictPort: true },
  });
  server.middlewares.use("/__lane_test", (_, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(
      '<!doctype html><html lang="ko"><title>합성 차로 안내 검사</title></html>',
    );
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({
      headless: true,
      ...(process.platform === "win32" ? { channel: "msedge" } : {}),
    });
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === "http://127.0.0.1:18621"
        ? route.continue()
        : route.abort(),
    );
    await page.goto("http://127.0.0.1:18621/__lane_test");
    const result = await page.evaluate(async (actualInstructions) => {
      const { lanePreparationSpeech, providerLanePreview, spokenManeuver, maneuverAction } =
        await import("/src/navigation/lanePreparation.ts");
      const { BrowserMemberGuidance } =
        await import("/src/navigation/browserMemberGuidance.ts");
      const { browserRouteProgress } =
        await import("/src/navigation/browserRouteProgress.ts");
      let checks = 0;
      function check(value, message) {
        if (!value) throw Error(message);
        ++checks;
      }
      const originalInstruction = "1, 2차로를 이용하여 좌회전";
      check(maneuverAction("12시 방향", 29) === "직진" && spokenManeuver("12시 방향", 38, 29).endsWith("직진하세요."),
        "ordinary twelve o'clock is straight on the screen and the speaker");
      check(maneuverAction("12시 방향", 81).includes("회전교차로") &&
        spokenManeuver("독립기념관IC 방면으로 12시 방향", 38, 81, true).endsWith("회전교차로에서 12시 방향으로 나가세요."),
        "the same clock wording at a roundabout retains the exit direction");
      check(
        providerLanePreview(originalInstruction, 495).endsWith(
          originalInstruction,
        ),
        "preserve the full provider instruction",
      );
      check(
        providerLanePreview("좌회전 후 2차로 이용", 400).endsWith(
          "좌회전 후 2차로 이용",
        ),
        "do not reinterpret lanes after a turn as current lanes",
      );
      check(
        providerLanePreview("1차로 진입 금지", 400).endsWith("1차로 진입 금지"),
        "preserve a lane restriction instead of recommending that lane",
      );
      check(
        providerLanePreview("교차로를 지나 왼쪽 차로로 진행", 400).endsWith(
          "교차로를 지나 왼쪽 차로로 진행",
        ),
        "keep a real relative lane instruction without creating a numbered lane",
      );
      for (const [text, distance] of [
        ["좌회전", 400],
        ["교차로에서 좌회전", 400],
        ["회전교차로에서 두 번째 출구", 400],
        ["", 400],
        ["1차로\n이용", 400],
        [originalInstruction, 501],
        [originalInstruction, 0],
        [originalInstruction, NaN],
      ])
        check(
          providerLanePreview(text, distance) === null,
          "do not invent a provider lane instruction",
        );
      for (const item of actualInstructions)
        check(
          providerLanePreview(item.text, 400)?.endsWith(item.text),
          "stored provider lane instruction remains unchanged",
        );
      const scale = (6371000 * Math.PI) / 180;
      const point = (meters) => ({
        latitude: 37 + meters / scale,
        longitude: 127,
      });
      const geometry = Array.from({ length: 8 }, (_, i) => point(i * 100));
      const guides = [
        {
          guide_id: "start",
          source_index: 0,
          type: 100,
          text: "출발지",
          route_distance_m: 0,
          geometry_index: 0,
          ...geometry[0],
        },
        {
          guide_id: "turn",
          source_index: 1,
          type: 1,
          text: "좌회전",
          route_distance_m: 600,
          geometry_index: 6,
          ...geometry[6],
        },
        {
          guide_id: "end",
          source_index: 2,
          type: 101,
          text: "목적지",
          route_distance_m: 700,
          geometry_index: 7,
          ...geometry[7],
        },
      ];
      const bundle = {
        navigation_attempt_id: "attempt",
        search_id: "search",
        route_id: "route",
        route_version: 1,
        stored_route_version: 1,
        location_source: "LIVE",
        route_source: "REAL",
        geometry,
        guides,
        distance_m: 700,
        duration_sec: 70,
        received_at: "2026-11-26T00:00:00Z",
        request_snapshot: {
          origin: geometry[0],
          destination: geometry[7],
          preferences: {},
        },
      };
      const evidence = {
        searchId: "search",
        routeId: "route",
        routeVersion: 1,
        guideId: "turn",
        targetName: "시험교차로",
        laneNumbers: [2, 1, 2],
        preparationStartIndex: 0,
        laneStartIndex: 0,
      };
      const text = (item, index = 1) =>
        lanePreparationSpeech(bundle, guides[1], index, [item]);
      check(
        !/[0-9]+차로/.test(text(evidence)),
        "numbered evidence does not produce a spoken lane number",
      );
      for (const [type, turn, numbers] of [
        [1, "좌회전", [1]],
        [2, "우회전", [3, 4]],
        [3, "유턴", [1, 2]],
      ]) {
        const instruction = { ...guides[1], type, text: "직진" };
        const value = lanePreparationSpeech(bundle, instruction, 1, [
          { ...evidence, laneNumbers: numbers },
        ]);
        check(
          value ===
            `시험교차로에서 ${turn} 예정입니다. ${type === 3 ? "유턴 가능 차로를 확인하고 준비해 주세요." : `${turn} 차로를 확인해 주세요.`}`,
          "use exact preparation wording and documented guide type",
        );
      }
      for (const type of [0, 5, 6, 7, 70, 100, 101, 999])
        check(
          lanePreparationSpeech(bundle, { ...guides[1], type }, 1, [
            evidence,
          ]) === null,
          "do not guess left/right/u-turn for other maneuver codes",
        );
      for (const change of [
        { searchId: "other" },
        { routeId: "other" },
        { routeVersion: 2 },
        { guideId: "other" },
        { targetName: "" },
        { targetName: "교차로\n지시" },
        { laneNumbers: [] },
        { laneNumbers: [0] },
        { laneNumbers: [1.5] },
        { laneNumbers: [13] },
        { laneNumbers: undefined },
        { preparationStartIndex: -1 },
        { preparationStartIndex: 7 },
        { laneStartIndex: -1 },
        { laneStartIndex: 7 },
      ])
        check(
          text({ ...evidence, ...change }) === null,
          "reject invalid evidence " + JSON.stringify(change),
        );
      check(
        lanePreparationSpeech(bundle, guides[1], 1, []) === null,
        "missing lanes stay unknown",
      );
      check(
        lanePreparationSpeech(bundle, guides[1], 1, [evidence, evidence]) ===
          null,
        "ambiguous evidence is suppressed",
      );
      check(
        text(evidence, 6) === null,
        "no delayed instruction at the target anchor",
      );
      const blocked = { ...evidence, preparationStartIndex: 3 };
      const plan = browserRouteProgress(bundle);
      check(plan.instruction(0).upcomingTurn === undefined, "distant junction is not marked");
      check(plan.instruction(320).upcomingTurn === bundle.geometry[guides[1].geometry_index],
        "the upcoming junction uses the saved guide vertex");
      check(plan.instruction(610).upcomingTurn === undefined, "destination is not a turn marker");
      for (const type of [0, 29, 1000]) {
        const straight = browserRouteProgress({ ...bundle, guides: [guides[0], { ...guides[1], type }, guides[2]] });
        check(straight.instruction(320).upcomingTurn === undefined, "no junction marker for guide " + type);
      }
      const precise = {
        ...evidence,
        preparationStartIndex: 1,
        window: {
          start: { segmentIndex: 0, fraction: 0.4 },
          laneStart: { segmentIndex: 0, fraction: 0.7 },
          end: { segmentIndex: 1, fraction: 0.2 },
        },
      };
      const preciseText = (meters, accuracy = 5, item = precise) => {
        const p = plan.instruction(meters, accuracy);
        return lanePreparationSpeech(
          bundle,
          guides[1],
          p.geometryIndex,
          [item],
          p.laneProgress,
        );
      };
      check(
        preciseText(44) === null,
        "uncertainty must fully clear the fractional start",
      );
      check(
        preciseText(46)?.includes("차로가 생긴 뒤"),
        "sparse geometry allows preparation before the next vertex, conditional on future lanes",
      );
      check(
        !preciseText(76)?.includes("차로가 생긴 뒤"),
        "fully passed lane start uses existing lane wording",
      );
      check(
        preciseText(117) === null,
        "uncertainty extending beyond interval end suppresses preparation",
      );
      check(
        preciseText(113) !== null,
        "allow only inside the confirmed interval",
      );
      check(
        lanePreparationSpeech(bundle, guides[1], 0, [precise]) === null,
        "fractional windows need current matched progress",
      );
      for (const window of [
        { ...precise.window, start: { segmentIndex: 0, fraction: NaN } },
        { ...precise.window, start: { segmentIndex: 0, fraction: -1 } },
        { ...precise.window, start: { segmentIndex: 0.5, fraction: 0.4 } },
        { ...precise.window, start: { segmentIndex: 9, fraction: 0.4 } },
        { ...precise.window, start: precise.window.end },
        { ...precise.window, end: { segmentIndex: 6, fraction: 1 } },
        { ...precise.window, laneStart: { segmentIndex: 6, fraction: 1 } },
      ])
        check(
          preciseText(76, 5, { ...precise, window }) === null,
          "reject invalid or out-of-route windows",
        );
      const duplicateBundle = {
        ...bundle,
        geometry: [geometry[0], ...geometry],
        guides: guides.map((g) => ({
          ...g,
          geometry_index: g.geometry_index === 0 ? 0 : g.geometry_index + 1,
        })),
      };
      const duplicateProgress = browserRouteProgress(
        duplicateBundle,
      ).instruction(46, 5);
      check(
        lanePreparationSpeech(
          duplicateBundle,
          duplicateBundle.guides[1],
          duplicateProgress.geometryIndex,
          [precise],
          duplicateProgress.laneProgress,
        ) === null,
        "zero-length source segments cannot anchor a preparation interval",
      );
      check(
        text(blocked, plan.instruction(305, 10).geometryIndex) === null,
        "location error must clear the earlier exit",
      );
      check(
        text(blocked, plan.instruction(315, 10).geometryIndex) !== null,
        "allow after the location error clears the earlier exit",
      );
      check(text(blocked, 2) === null, "hold before the earlier exit");
      check(
        text(blocked, 3) !== null,
        "allow after the earlier exit even when lanes already exist",
      );
      check(
        text({ ...evidence, laneStartIndex: 5 }, 2).includes("차로가 생긴 뒤"),
        "announce a future pocket lane",
      );
      check(
        !text({ ...evidence, laneStartIndex: 5 }, 5).includes("차로가 생긴 뒤"),
        "existing lanes use preparation wording",
      );

      let now = 1800000000000;
      Date.now = () => now;
      const lines = [];
      let cancellations = 0;
      let manualSpeech = false;
      let activeUtterance = null;
      function completeSpeech() {
        const finished = activeUtterance;
        activeUtterance = null;
        finished?.dispatchEvent(new Event("end"));
      }
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          get speaking() { return !!activeUtterance; },
          speak: (utterance) => {
            check(!activeUtterance, "an extra sentence never queues behind active speech");
            activeUtterance = utterance;
            lines.push(utterance.text);
            if (!manualSpeech) queueMicrotask(() => {
              if (activeUtterance === utterance) completeSpeech();
            });
          },
          cancel: () => {
            ++cancellations;
            const cancelled = activeUtterance;
            activeUtterance = null;
            cancelled?.dispatchEvent(new Event("error"));
          },
        },
      });
      let success;
      let activeWatch = false;
      navigator.geolocation.watchPosition = (callback) => {
        success = callback;
        activeWatch = true;
        return 1;
      };
      navigator.geolocation.clearWatch = () => {
        activeWatch = false;
      };
      const settle = async () => {
        for (let i = 0; i < 12; i++) await Promise.resolve();
      };
      const controllers = [];
      function controller(turnText = "좌회전", turnType = 1, arrivalTest, routeGuides = guides, routeGeometry = geometry, speedLimits, hotspotDistances) {
        let currentBundle = {
          ...bundle,
          geometry: routeGeometry,
          speed_limits: speedLimits,
          accident_hotspot_distances_m: hotspotDistances,
          guides: routeGuides.map((guide) =>
            guide.guide_id === "turn"
              ? { ...guide, text: turnText, type: turnType }
              : guide,
          ),
        };
        let attempt = {
          id: "attempt",
          search_id: "search",
          route_id: "route",
          route_version: 1,
          state: "NAVIGATING",
          location_source: "LIVE",
        };
        if (arrivalTest) currentBundle.request_snapshot = {
          ...currentBundle.request_snapshot, destination: point(1500),
        };
        let state;
        const client = {
          get: async () => attempt,
          guidance: async () => currentBundle,
          finish: async (_, body) => {
            if (!arrivalTest) throw Error("Unexpected arrival");
            arrivalTest.calls.push(body);
            if (arrivalTest.failure === "before") {
              arrivalTest.failure = null;
              throw Error("Offline");
            }
            attempt = { ...attempt, state: "ARRIVAL_ESTIMATED" };
            if (arrivalTest.failure === "after") throw Error("Lost reply");
            return attempt;
          },
        };
        const engine = new BrowserMemberGuidance(
          client,
          { attempt },
          (value) => {
            state = value;
          },
        );
        controllers.push(engine);
        engine.start();
        return {
          engine,
          client,
          state: () => state,
          advance: (milliseconds) => { now += milliseconds; },
          changeVersion: () => {
            attempt = { ...attempt, route_version: 2 };
            currentBundle = { ...currentBundle, route_version: 2 };
          },
          emit: async (meters, accuracy = 1, age = 0, heading = 0) => {
            now += 1000;
            if (activeWatch)
              success({
                timestamp: now - age,
                coords: { ...point(meters), accuracy, heading, speed: 10 },
              });
            await settle();
          },
        };
      }
      try {
        const moving = controller();
        let releaseRoute;
        moving.client.reroute = () => new Promise((resolve) => { releaseRoute = resolve; });
        for (const meters of [0, 5, 10, 15]) await moving.emit(meters);
        for (const meters of [20, 25, 30]) await moving.emit(meters, 1, 0, 180);
        check(moving.state().phase === "rerouting" && releaseRoute, "start a new route request after repeated opposite course");
        await moving.emit(45);
        check(!moving.state().progress && moving.state().lastPosition.position.latitude === point(45).latitude,
          "accepted live GPS follows the vehicle while route directions are pending");
        const nextBundle = { ...moving.state().bundle, route_version: 2 };
        releaseRoute({attempt: { ...moving.state().attempt, route_version: 2 }, bundle: nextBundle});
        await settle();
        check(moving.state().phase === "locating" && moving.state().lastPosition.position.latitude === point(45).latitude &&
          !moving.state().progress, "new route retains only the last vehicle fix until matched");
        moving.engine.pause();
        check(moving.state().lastPosition === null, "stopping capture clears displayed vehicle position");
        moving.engine.dispose();
        const { BrowserSpeedAlert } = await import("/src/navigation/browserSpeedAlert.ts");
        const visualSpeed = new BrowserSpeedAlert();
        for (const ts of [1000, 2000, 3000])
          visualSpeed.update(30, 13, ts, true, () => true, () => { throw Error("muted alert"); });
        check(visualSpeed.sustained(3000), "muted overspeed appears after sustained accurate speed");
        check(!visualSpeed.sustained(5501), "stale speed clears overspeed");
        check(!visualSpeed.observe(50, 13, 4000), "new limit clears previous road warning");
        check(!visualSpeed.observe(30, 9, 5000), "speed inside GPS tolerance stays unmarked");
        check(!visualSpeed.observe(null, 20, 6000), "unmatched road never claims overspeed");
        for (const [type, instruction, preparation] of [
          [1, "좌회전", "좌회전 차로를 확인해 주세요."],
          [2, "우회전", "우회전 차로를 확인해 주세요."],
          [3, "유턴", "유턴 가능 차로를 확인하고 준비해 주세요."],
          [0, "직진", null],
        ]) {
          lines.length = 0;
          const replay = controller(instruction, type);
          await replay.emit(0);
          await replay.emit(0);
          await replay.emit(1);
          for (let m = 21; m <= 581; m += 20) await replay.emit(m);
          check(
            lines.length === 2 && (preparation ? lines[0].includes(preparation) : lines.every((line) => /(?:미터 앞|잠시 후), 직진하세요\.$/.test(line))),
            "prepare from route type without lane evidence",
          );
          check(
            !/[0-9]+차로|차로 변경 후/.test(lines.join(" ")),
            "do not generate numbered lanes or the superseded lane-change wording",
          );
          check(
            !preparation || !lines[1].includes(preparation),
            "near turn does not repeat preparation",
          );
          replay.engine.dispose();
          check(!activeWatch, "generic preparation disposal stops capture");
        }
        lines.length = 0;
        const windowReplay = controller();
        await windowReplay.emit(0);
        await windowReplay.emit(0);
        await windowReplay.emit(1);
        const mutableWindow = {
          start: { segmentIndex: 3, fraction: 0.5 },
          laneStart: { segmentIndex: 3, fraction: 0.6 },
          end: { segmentIndex: 4, fraction: 0.5 },
        };
        check(
          windowReplay.engine.setLanePreparations("attempt", [
            { ...evidence, preparationStartIndex: 4, window: mutableWindow },
          ]),
          "attach version-bound fractional preparation window",
        );
        mutableWindow.start.fraction = 0.99;
        mutableWindow.end.fraction = 0.05;
        for (let m = 21; m <= 581; m += 20) await windowReplay.emit(m);
        check(
          lines.length === 2 && lines[0].includes("좌회전 차로를 확인해 주세요"),
          "window is copied and speaks once before coarse vertex timing",
        );
        check(
          !lines[1].includes("차로 변경"),
          "fractional preparation preserves separate near-turn guidance",
        );
        windowReplay.engine.dispose();
        check(
          !activeWatch,
          "fractional window replay releases position subscription",
        );
        for (const [type, turn] of [
          [2, "우회전"],
          [3, "유턴"],
        ]) {
          lines.length = 0;
          const replay = controller(turn, type);
          await replay.emit(0);
          await replay.emit(0);
          await replay.emit(1);
          check(
            replay.engine.setLanePreparations("attempt", [evidence]),
            "attach turn-specific lane evidence",
          );
          for (let m = 21; m <= 581; m += 20) await replay.emit(m);
          check(
            lines.length === 2 &&
              lines[0].includes(
                turn === "유턴"
                  ? "유턴 가능 차로를 확인하고 준비해 주세요."
                  : `${turn} 차로를 확인해 주세요.`,
              ),
            "right/u-turn preparation speaks once before near turn",
          );
          check(
            lines[1].includes(turn) && !lines[1].includes("차로 변경"),
            "right/u-turn near instruction remains separate",
          );
          replay.engine.dispose();
          check(
            !activeWatch &&
              !replay.engine.setLanePreparations("attempt", [evidence]),
            "right/u-turn disposal rejects late data",
          );
        }
        lines.length = 0;
        const first = controller();
        await first.emit(0);
        await first.emit(0);
        await first.emit(1);
        const suppliedNumbers = [1, 2];
        check(
          first.engine.setLanePreparations("attempt", [
            { ...evidence, laneNumbers: suppliedNumbers },
          ]),
          "attach verified evidence to the active attempt",
        );
        suppliedNumbers.length = 0;
        for (let m = 21; m <= 581; m += 20) await first.emit(m);
        check(
          lines.length === 2,
          "lane preparation and near turn each speak once",
        );
        check(
          lines[0].includes("차로") && lines[0].includes("500미터"),
          "prepare around 500m through normal location entry with copied evidence",
        );
        check(
          !lines[1].includes("차로") && lines[1].includes("좌회전"),
          "retain near turn guidance",
        );
        first.changeVersion();
        now += 16000;
        first.engine.tick();
        await settle();
        check(
          !first.engine.setLanePreparations("attempt", [evidence]),
          "discard stale lane response after a new route version",
        );
        const previous = lines.length;
        for (const m of [1, 1, 21, 41, 61, 81, 101, 121]) await first.emit(m);
        check(lines.length === previous + 1 && lines.at(-1).startsWith("경로가 바뀌었어요. 약 600미터") &&
          lines.at(-1).endsWith("좌회전하세요.") && !lines.at(-1).includes("시험교차로"),
          "new route announces its current turn once beyond ordinary thresholds without old lane evidence");
        for (let m = 141; m <= 561; m += 20) await first.emit(m);
        check(lines.length === previous + 3 && !lines.at(-1).includes("경로가 바뀌었어요") && lines.at(-1).endsWith("좌회전하세요."),
          "an early reroute announcement leaves the later preparation and final turn intact");
        first.engine.dispose();
        check(
          !activeWatch && !first.engine.setLanePreparations("attempt", []),
          "dispose releases capture and rejects late evidence",
        );
        for (const muted of [false, true]) {
          lines.length = 0;
          const closeRoute = controller();
          for (const m of [550, 551, 552]) await closeRoute.emit(m);
          closeRoute.changeVersion();
          closeRoute.advance(16000);
          closeRoute.engine.tick();
          await settle();
          lines.length = 0;
          if (muted) localStorage.setItem("driveup.guidance-muted.v1", "on");
          for (const m of [553, 554, 555, 556, 557]) await closeRoute.emit(m);
          check(lines.length === (muted ? 0 : 1) && (muted || lines[0].startsWith("경로가 바뀌었어요.")),
            "new route near the junction respects mute and never repeats the immediate action");
          localStorage.removeItem("driveup.guidance-muted.v1");
          closeRoute.engine.dispose();
        }

        const reconnecting = controller();
        await reconnecting.emit(210);
        await reconnecting.emit(211);
        await reconnecting.emit(212);
        check(reconnecting.state().phase === "navigating", "resume from an accurate mid-route fix");
        reconnecting.advance(9000);
        reconnecting.engine.tick();
        check(reconnecting.state().progress === null && activeWatch, "keep capture during a GPS gap");
        await reconnecting.emit(222);
        await reconnecting.emit(222);
        check(
          reconnecting.state().phase === "navigating" && reconnecting.state().attempt.id === "attempt",
          "resume the same route while stationary when GPS returns",
        );
        reconnecting.engine.dispose();

        lines.length = 0;
        const late = controller();
        await late.emit(0);
        await late.emit(0);
        await late.emit(1);
        late.engine.setLanePreparations("attempt", [
          { ...evidence, preparationStartIndex: 5 },
        ]);
        for (let m = 21; m <= 581; m += 20) {
          if (m > 530) manualSpeech = true;
          await late.emit(m);
        }
        check(
          lines.length === 3,
          "late clearance can follow generic preparation without suppressing near guidance",
        );
        check(
          lines[0].includes("차로를 확인해 주세요") &&
            !lines[0].includes("시험교차로") &&
            lines[1].includes("시험교차로"),
          "generic preparation does not claim a verified approach or lane number",
        );
        const cancelBefore = cancellations;
        await late.emit(590, 100);
        manualSpeech = false;
        check(
          cancellations > cancelBefore && late.state().progress === null,
          "uncertain position cancels speech and hides guidance",
        );
        late.engine.pause();
        check(
          !activeWatch && late.state().phase === "paused",
          "pause stops location capture",
        );
        late.engine.dispose();

        lines.length = 0;
        const source = actualInstructions[0] ?? {
          text: originalInstruction,
          type: 1,
        };
        const automatic = controller(source.text, source.type);
        await automatic.emit(0);
        await automatic.emit(0);
        await automatic.emit(1);
        // Intentionally no setLanePreparations call: use the existing guide.text path.
        for (let meters = 21; meters <= 581; meters += 20)
          await automatic.emit(meters);
        check(
          lines.length === 2,
          "provider text automatically reaches preparation and near speech once",
        );
        check(
          lines[0].includes("500미터 앞, ") &&
            lines[0].endsWith(source.text),
          "automatically preview source data for the target point without a synthetic lane adapter",
        );
        check(
          lines[1].endsWith(source.text),
          "near instruction preserves the same source text",
        );
        automatic.engine.dispose();
        lines.length = 0;
        const nearbyTurns = [
          guides[0],
          ...[[2, "좌회전", 1], [3, "유턴", 3], [5, "우회전", 2]].map(([index, text, type]) => ({
            guide_id: String(index), source_index: index, geometry_index: index,
            route_distance_m: index * 100, ...geometry[index], type, text,
          })),
          guides[2],
        ];
        const passing = controller(undefined, undefined, undefined, nearbyTurns);
        manualSpeech = true;
        const beforePassing = cancellations;
        await passing.emit(0);
        await passing.emit(0);
        await passing.emit(1);
        for (let m = 21; m <= 461; m += 20) await passing.emit(m);
        check(lines.length === 1 && lines[0].includes("좌회전") && cancellations === beforePassing,
          "a sentence survives its near stage, two guide boundaries and subsequent GPS fixes");
        completeSpeech();
        await settle();
        check(lines.length === 2 && lines[1] === "약 40미터 앞, 우회전하세요.",
          "on completion only the current instruction and its new distance are spoken");
        const lastTurn = activeUtterance;
        passing.engine.pause();
        lastTurn.dispatchEvent(new Event("end"));
        await settle();
        check(lines.length === 2 && !activeUtterance, "a late end after pause cannot resume speech");
        passing.engine.dispose();

        lines.length = 0;
        const stale = controller(undefined, undefined, undefined, nearbyTurns);
        await stale.emit(0);
        await stale.emit(0);
        await stale.emit(1);
        for (let m = 21; m <= 161; m += 20) await stale.emit(m);
        stale.advance(5000);
        completeSpeech();
        await settle();
        check(lines.length === 1, "a sentence finishing after the last location expired cannot trigger near guidance");
        await stale.emit(162);
        await stale.emit(163);
        check(lines.length === 2 && lines[1] === "약 40미터 앞, 좌회전하세요.",
          "a fresh matched fix resumes the current near stage once");
        localStorage.setItem("driveup.guidance-muted.v1", "on");
        stale.engine.tick();
        check(!activeUtterance, "muting immediately stops the current voice on the next update");
        localStorage.removeItem("driveup.guidance-muted.v1");
        stale.engine.dispose();

        for (const timedOut of [false, true]) {
          lines.length = 0;
          const loop = controller(undefined, undefined, undefined, nearbyTurns, [...geometry, point(400)]);
          await loop.emit(0);
          await loop.emit(0);
          await loop.emit(1);
          for (let m = 21; m <= 401; m += 20) await loop.emit(m);
          const beforeAmbiguous = activeUtterance;
          await loop.emit(421, 5, 0, null);
          check(loop.state().phase === "locating" && beforeAmbiguous && activeUtterance === beforeAmbiguous,
            "fresh ambiguous location keeps the started maneuver but hides unconfirmed guidance");
          if (timedOut) {
            loop.advance(5000);
            loop.engine.tick();
            check(!activeUtterance, "stale GPS cancels even after an ambiguous match");
          } else {
            completeSpeech();
            await settle();
            check(lines.length === 1 && !activeUtterance, "finishing during ambiguity does not enqueue another turn");
          }
          loop.engine.dispose();
        }
        lines.length = 0;
        const speedFirst = controller(undefined, undefined, undefined, guides, geometry, [{ start: 0, end: 1, kmh: 20 }]);
        await speedFirst.emit(0);
        await speedFirst.emit(0);
        await speedFirst.emit(1);
        for (let m = 21; m <= 461; m += 20) await speedFirst.emit(m);
        check(lines.length === 2 && lines[0].includes("속도를 줄여") && activeUtterance?.text.includes("좌회전"),
          "a due maneuver takes priority over an active speed reminder");
        speedFirst.engine.dispose();
        manualSpeech = false;
        lines.length = 0;
        const nearSpeed = controller(undefined, undefined, undefined, guides, geometry, [{ start: 0, end: 1, kmh: 20 }]);
        for (const m of [470, 471, 472, 480, 490, 500, 510, 520, 530, 540, 550, 560])
          await nearSpeed.emit(m);
        check(lines.some(line => line.includes("좌회전")) && lines.every(line => !line.includes("속도를 줄여")),
          "while approaching the turn, keep a speed message out of the maneuver time window");
        nearSpeed.engine.dispose();
        lines.length = 0;
        const hotspot = controller(undefined, undefined, undefined, guides, geometry, undefined, [370, 410]);
        for (let meters = 0; meters <= 440; meters += 20) await hotspot.emit(meters);
        check(lines.filter(line => line.includes("사고 다발 구간")).length === 1,
          "a verified hotspot is announced once, with nearby hotspot notifications grouped");
        hotspot.engine.dispose();
        lines.length = 0;
        localStorage.setItem("driveup.guidance-muted.v1", "on");
        const silentHotspot = controller(undefined, undefined, undefined, guides, geometry, undefined, [370]);
        for (let meters = 0; meters <= 440; meters += 20) await silentHotspot.emit(meters);
        check(lines.length === 0, "muted guidance suppresses hotspot speech");
        silentHotspot.engine.dispose();
        localStorage.removeItem("driveup.guidance-muted.v1");
        for (const failure of [null, "after", "before"]) {
          const scenario = { failure, calls: [] };
          const arrival = controller("좌회전", 1, scenario);
          const muted = failure === "before";
          if (muted) localStorage.setItem("driveup.guidance-muted.v1", "on");
          lines.length = 0;
          await arrival.emit(1570.1, 20);
          await arrival.emit(1570, 20.1);
          await arrival.emit(1500, 5, 5100);
          check(activeWatch && scenario.calls.length === 0, "outside, inaccurate and stale fixes do not finish");
          await arrival.emit(1570, 20);
          check(!activeWatch && scenario.calls.length === 1 && scenario.calls[0].fixes.length === 1 &&
            scenario.calls[0].outcome === "ARRIVAL_ESTIMATED", "first raw boundary fix finishes even far from the road endpoint at driving speed");
          if (muted) {
            check(arrival.state().phase === "error" && arrival.state().arrivalPending, "failed save retains arrival");
            arrival.engine.end();
            arrival.engine.start();
            await settle();
          }
          check(arrival.state().phase === "ended" && arrival.state().arrivalSavedNow && scenario.calls.length === (muted ? 2 : 1),
            "lost reply is recovered without duplicate POST and failed save can retry");
          const cancellationsBeforeExit = cancellations;
          arrival.engine.dispose();
          check(cancellationsBeforeExit === cancellations && lines.length === (muted ? 0 : 1) &&
            (muted || lines[0] === "목적지 부근에 도착하여 경로 안내를 종료합니다."),
            "announce arrival once, respect mute, and let it complete after disposal");
          localStorage.removeItem("driveup.guidance-muted.v1");
        }
      } finally {
        controllers.forEach((engine) => engine.dispose());
      }
      return {
        checks,
        externalProviderCalls: 0,
        storedProviderInstructionsChecked: actualInstructions.length,
        storedNumberedProviderInstructions: actualInstructions.filter((item) =>
          /[0-9]+\s*차(?:로|선)/.test(item.text),
        ).length,
        structuredLaneStartObservations: 0,
      };
    }, providerRecords);
    assert.ok(result.checks >= 30);
    result.privateCatalogueChecked = Boolean(
      process.env.DRIVEUP_PRIVATE_LANE_CATALOGUE,
    );
    result.actualLaneInstructionsAvailable =
      result.storedProviderInstructionsChecked > 0;
    console.log(JSON.stringify(result));
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

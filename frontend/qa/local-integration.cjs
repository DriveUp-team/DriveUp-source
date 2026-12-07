const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
for (const extension of [".ts", ".tsx"])
  require.extensions[extension] = (module, file) =>
    module._compile(
      ts.transpileModule(fs.readFileSync(file, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2020,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText,
      file,
    );
const { parseGrowth } = require("../src/api/growth.ts");
const {
  parseGuidance,
  loadNativeGuidance,
} = require("../src/navigation/nativeGuidance.ts");
const { getNativeOrigin } = require("../src/lib/nativeLocation.ts");
const {
  lanePreparationText,
} = require("../src/components/LanePreparationPanel.tsx");
const { BrowserUserSession } = require("../src/auth/BrowserUserSession.ts");
const growth = {
  xp: 120,
  level: 2,
  completed_sessions: 3,
  avatar_stage: "입문",
  achievements: ["첫 이용 완료"],
  notice: "시험 응답",
};
const initial = {
  token: "qa-token",
  search_id: "s",
  route_id: "r",
  route_version: 1,
  sequence: 1,
  location_source: "NONE",
  state: "READY",
  detail: "준비",
  progress: null,
  remaining_geometry_m: null,
  eta_sec: null,
  position: null,
  next_guide: null,
  voice: { ready: false, muted: false, status: "준비 전" },
  geometry: [
    { latitude: 37, longitude: 127 },
    { latitude: 37.01, longitude: 127 },
  ],
  distance_m: 1100,
  duration_sec: 300,
  live_available: true,
};
const active = {
  ...initial,
  sequence: 2,
  state: "RUNNING",
  location_source: "LIVE",
  progress: 0.1,
  remaining_geometry_m: 900,
  position: { latitude: 37, longitude: 127, heading: null, moving: false },
  next_guide: { id: "g", text: "좌회전", type: 1, distance_m: 200 },
};
const calls = [];
let handler = () => ({});
const bridge = {
  onmessage: null,
  postMessage(text) {
    const request = JSON.parse(text);
    calls.push(request);
    Promise.resolve()
      .then(() => handler(request))
      .then(
        (data) =>
          bridge.onmessage({
            data: JSON.stringify({ id: request.id, ok: true, data }),
          }),
        () =>
          bridge.onmessage({
            data: JSON.stringify({
              id: request.id,
              ok: false,
              error: "시험 실패",
            }),
          }),
      );
  },
};
global.window = { DriveUpNative: bridge };
global.document = { hidden: false };

function originResponse(request, override = {}) {
  const request_id = request.payload.request_id;
  if (request.action === "location.begin")
    return {
      request_id,
      supported: true,
      precise_permission: true,
      permission_state: "PRECISE",
      gps_enabled: true,
      cleanup_pending: false,
    };
  if (request.action === "location.current")
    return {
      request_id,
      source: "LIVE",
      mocked: false,
      latitude: 37,
      longitude: 127,
      accuracy_m: 12,
      age_ms: 50,
      captured_at_ms: Date.now() - 50,
      ...override,
    };
  return {};
}

(async () => {
  assert.deepEqual(parseGrowth(growth), growth);
  const manyAchievements = Array.from(
    { length: 105 },
    (_, index) => `이용 완료 ${(index + 1) * 5}회`,
  );
  assert.deepEqual(
    parseGrowth({ ...growth, achievements: manyAchievements }).achievements,
    manyAchievements,
  );
  for (const mutation of [
    { xp: -1 },
    { level: 0 },
    { completed_sessions: 1.5 },
    { achievements: ["a", "a"] },
    { xp: null },
  ])
    assert.throws(() => parseGrowth({ ...growth, ...mutation }));
  let count = 0,
    resolveSlow;
  const prefs = { left_turn: 1, uturn: 2, congestion: 2, max_extra_minutes: 5 };
  const session = new BrowserUserSession("http://127.0.0.1", async (url) => {
    count++;
    if (url.endsWith("/growth"))
      return new Promise((resolve) => {
        resolveSlow = resolve;
      });
    return new Response(JSON.stringify(prefs));
  });
  await assert.rejects(session.api.getGrowth());
  assert.equal(count, 0);
  await session.acceptToken("qa.account.token");
  const pendingGrowth = session.api.getGrowth();
  await new Promise((r) => setImmediate(r));
  session.signOut();
  resolveSlow(new Response(JSON.stringify(growth)));
  await assert.rejects(pendingGrowth, (e) => e.name === "AbortError");
  assert.equal(parseGuidance(active, initial).location_source, "LIVE");
  for (const mutation of [
    { route_id: "wrong" },
    { route_version: 2 },
    { token: "old" },
    { state: "PAUSED" },
    { position: null },
    { progress: 1.1 },
    { eta_sec: 50 },
  ])
    assert.throws(() => parseGuidance({ ...active, ...mutation }, initial));
  assert.match(lanePreparationText("r", 1, "g"), /차로 정보가 없어요/);
  assert.match(
    lanePreparationText("r", 1, "g", {
      routeId: "r",
      routeVersion: 2,
      guideId: "g",
      labels: ["1차로"],
    }),
    /차로 정보가 없어요/,
  );
  assert.match(
    lanePreparationText("r", 1, "g", {
      routeId: "r",
      routeVersion: 1,
      guideId: "g",
      labels: ["1차로", "2차로"],
    }),
    /1차로 · 2차로/,
  );
  handler = originResponse;
  const origin = await getNativeOrigin(new AbortController().signal);
  assert.equal(origin.name, "현재 위치");
  assert.equal(origin.latitude, 37);
  assert.equal(calls.at(-1).action, "location.cancel");
  for (const bad of [
    { source: "REPLAY" },
    { mocked: true },
    { request_id: "different-request" },
    { accuracy_m: 201 },
    { age_ms: 30001 },
    { latitude: 91 },
  ]) {
    handler = (r) => originResponse(r, bad);
    await assert.rejects(getNativeOrigin(new AbortController().signal));
  }
  const beforeHidden = calls.length;
  document.hidden = true;
  await assert.rejects(
    getNativeOrigin(new AbortController().signal),
    (error) => error.name === "AbortError",
  );
  document.hidden = false;
  assert.equal(calls.length, beforeHidden);
  let late;
  handler = (r) =>
    r.action === "location.current"
      ? new Promise((resolve) => {
          late = resolve;
        })
      : originResponse(r);
  const controller = new AbortController(),
    request = getNativeOrigin(controller.signal);
  await new Promise((r) => setImmediate(r));
  controller.abort();
  await assert.rejects(request, (e) => e.name === "AbortError");
  late({
    source: "LIVE",
    latitude: 37,
    longitude: 127,
    accuracy_m: 10,
    age_ms: 0,
  });
  handler = (r) =>
    r.action === "replay.guidance.prepare"
      ? { ticket: "ticket" }
      : r.action === "guidance.preview.open"
        ? initial
        : {};
  assert.equal(
    (await loadNativeGuidance("s", "r", new AbortController().signal)).route_id,
    "r",
  );
  handler = (r) =>
    r.action === "replay.guidance.prepare"
      ? { ticket: "ticket" }
      : r.action === "guidance.preview.open"
        ? { ...initial, route_id: "wrong" }
        : {};
  await assert.rejects(
    loadNativeGuidance("s", "r", new AbortController().signal),
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.at(-1).action, "guidance.preview.close");
  let finishOpen;
  handler = (r) =>
    r.action === "replay.guidance.prepare"
      ? { ticket: "late-ticket" }
      : r.action === "guidance.preview.open"
        ? new Promise((resolve) => {
            finishOpen = resolve;
          })
        : {};
  const cancelledOpen = new AbortController();
  const opening = loadNativeGuidance("s", "r", cancelledOpen.signal);
  await new Promise((r) => setImmediate(r));
  assert.equal(typeof finishOpen, "function");
  cancelledOpen.abort();
  finishOpen({ ...initial, token: "late-preview" });
  assert.equal(await opening, null);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.at(-1).action, "guidance.preview.close");
  assert.equal(calls.at(-1).payload.token, "late-preview");
  console.log(
    "PASS: native origin quality/cancellation, account-switch growth isolation, guidance identity/uncertainty, stale lane suppression; no external calls",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

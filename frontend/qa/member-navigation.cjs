// Contract and cancellation checks use synthetic data; no keys, locations or network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, file) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    }).outputText,
    file,
  );
const {
  createMemberNavigationClient,
  parseMemberNavigationAttempt,
  parseMemberGuidanceBundle,
  memberTripSummary,
  memberRouteFromBundle,
} = require("../src/navigation/memberNavigation.ts");
const { ApiError } = require("../src/api/errors.ts");
const { browserVehicleCourse, browserRouteProgress } = require("../src/navigation/browserRouteProgress.ts");
const attempt = (changes = {}) => ({
  id: "attempt-one",
  search_id: "search-one",
  route_id: "route-one",
  route_version: 1,
  reroute_generation: 0,
  location_source: "REPLAY",
  state: "READY",
  started_at: "2026-11-08T10:00:00+00:00",
  finished_at: null,
  completion_id: null,
  completion_kind: null,
  route_source: "REAL",
  distance_m: 100,
  duration_sec: 60,
  distance_kind: "PLANNED_ROUTE",
  location_evidence: "CLIENT_REPORTED",
  reward_status: "NOT_CONNECTED",
  resume_requires_location_check: true,
  ...changes,
});
const end = (a, state) => ({
  ...a,
  state,
  completion_kind: state,
  completion_id: `navigation-completion/${a.id}`,
  finished_at: "2026-11-08T10:01:00+00:00",
  resume_requires_location_check: false,
});
const rawBundle = (a = attempt()) => ({
  schema: 1,
  navigation_attempt_id: a.id,
  search_id: a.search_id,
  route_id: a.route_id,
  route_version: a.route_version,
  stored_route_version: 1,
  location_source: a.location_source,
  route_source: "REAL",
  received_at: "2026-11-08T09:00:00Z",
  request_snapshot: {
    origin: { latitude: 0, longitude: 0 },
    destination: { latitude: 0, longitude: 0.001 },
    preferences: {
      left_turn: 4,
      uturn: 4,
      congestion: 2,
      max_extra_minutes: 10,
    },
  },
  raw_route: {
    summary: { distance: 100, duration: 60 },
    sections: [
      {
        distance: 100,
        roads: [
          { vertexes: [0, 0, 0.0005, 0] },
          { vertexes: [0.0005, 0, 0.001, 0] },
        ],
      },
    ],
  },
  guides: [
    {
      guide_id: "guide-0",
      source_index: 0,
      type: 100,
      text: "출발",
      latitude: 0,
      longitude: 0,
      route_distance_m: 0,
      geometry_index: 0,
    },
    {
      guide_id: "guide-1",
      source_index: 1,
      type: 101,
      text: "도착",
      latitude: 0,
      longitude: 0.001,
      route_distance_m: 100,
      geometry_index: 3,
    },
  ],
});
const fix = {
  latitude: 0,
  longitude: 0,
  accuracy_m: 10,
  observed_at_ms: 1800000000000,
};
const input = {
  request_id: "stable-start-id",
  search_id: "search-one",
  route_id: "route-one",
  location_source: "REPLAY",
};

(async () => {
  const { PassageSamples } = require("../src/navigation/passageSamples.ts");
  const received = [];
  let expectedVersion = 1;
  const collecting = attempt({state: "NAVIGATING", location_source: "LIVE", supports_passage_samples: true});
  const clientForSamples = createMemberNavigationClient(async (path, options) => {
    assert.equal(path, "/api/v1/navigation/sessions/attempt-one/samples");
    const batch = options.body;
    assert.equal(batch.route_version, expectedVersion);
    assert.equal(batch.fixes.every(f => !("speed_accuracy_mps" in f)), true);
    received.push(...batch.fixes.map(f => f.observed_at_ms));
    return {accepted: true};
  });
  const samples = new PassageSamples(clientForSamples);
  const time = Date.now();
  const observation = stamp => ({latitude: 37, longitude: 127, observed_at_ms: stamp, accuracy_m: 3});
  samples.observe({...collecting, supports_passage_samples: false}, observation(time - 5000));
  samples.observe({...collecting, route_version: 2}, observation(time - 4000));
  samples.observe({...collecting, location_source: "REPLAY"}, observation(time - 3000));
  samples.observe(collecting, observation(time - 1000));
  samples.observe(collecting, observation(time - 1000));
  samples.observe(collecting, observation(time));
  await samples.finish(collecting);
  assert.deepEqual(received, [time - 1000, time]);
  expectedVersion = 2;
  const changedRoute = {...collecting, route_version: 2, supports_distance_samples: true};
  samples.observe(changedRoute, observation(time));
  await samples.finish(changedRoute);
  assert.deepEqual(received, [time - 1000, time, time]);

  const calls = [];
  let response = attempt();
  const client = createMemberNavigationClient(async (path, options) => {
    calls.push({ path, ...options });
    return response;
  });
  await client.create(input);
  await client.create(input);
  assert.deepEqual(
    calls.map((c) => c.body.request_id),
    ["stable-start-id", "stable-start-id"],
  );
  assert(
    calls.every(
      (c) => c.path === "/api/v1/navigation/sessions" && !("user" in c.body),
    ),
  );

  response = { attempt: attempt({ state: "NAVIGATING" }) };
  const before = calls.length;
  assert.equal((await client.active()).state, "NAVIGATING");
  assert.equal(calls.length, before + 1); // Recovery reads must not start GPS, match or finish.
  assert.equal(calls.at(-1).path, "/api/v1/navigation/sessions/active");

  response = {
    items: [end(attempt({ state: "NAVIGATING" }), "REPLAY_FINISHED")],
    next_cursor: 7,
  };
  const page = await client.history({ limit: 20, before: 12 });
  assert.equal(
    calls.at(-1).path,
    "/api/v1/navigation/sessions?limit=20&before=12",
  );
  assert.equal(page.next_cursor, 7);
  const summary = memberTripSummary(page.items[0]);
  assert.equal(summary.status, "가상 이동 종료");
  assert.equal(summary.rewardLabel, "가상 이동 보상 제외");
  assert.equal(summary.drivenDistanceM, null);
  assert.equal(
    memberTripSummary(attempt({ awarded_xp: null })).rewardLabel,
    "안내 종료 후 확인",
  );
  const replayEnded = end(attempt(), "REPLAY_FINISHED");
  const liveEnded = end(
    attempt({ location_source: "LIVE" }),
    "ARRIVAL_ESTIMATED",
  );
  assert.equal(memberTripSummary(liveEnded).rewardLabel, "지급 기록 없음");
  const noReward = parseMemberNavigationAttempt({
    ...replayEnded,
    reward_status: "NO_REWARD",
    awarded_xp: 0,
  });
  assert.equal(
    memberTripSummary(noReward).rewardLabel,
    "+0 XP · 가상 이동 보상 제외",
  );
  const abortedRecord = end(attempt({ location_source: "LIVE" }), "ABORTED");
  assert.equal(
    memberTripSummary(
      parseMemberNavigationAttempt({
        ...abortedRecord,
        reward_status: "NO_REWARD",
        awarded_xp: 0,
      }),
    ).rewardLabel,
    "+0 XP · 안내 중단으로 완료 보상 없음",
  );
  assert.equal(
    memberTripSummary(abortedRecord).rewardLabel,
    "지급 기록 없음",
  );
  const awarded = parseMemberNavigationAttempt({
    ...liveEnded,
    reward_status: "AWARDED",
    awarded_xp: 20,
  });
  assert.equal(
    memberTripSummary(awarded).rewardLabel,
    "+20 XP · 주행 완료 보상",
  );
  const detail = [
    {kind: "arrival", count: 1, xp: 20},
    {kind: "school_speed_compliant", count: 1, xp: 5},
  ];
  assert.deepEqual(parseMemberNavigationAttempt({ ...awarded, awarded_xp: 25, reward_breakdown: detail }).reward_breakdown, detail);
  for (const invalid of [
    [{kind: "arrival", count: 1, xp: 19}],
    [{kind: "new_reward", count: 1, xp: 20}],
    [{kind: "arrival", count: 0, xp: 20}],
    [{kind: "arrival", count: 1, xp: 10},{kind: "arrival", count: 1, xp: 10}],
  ]) {
    const historic = parseMemberNavigationAttempt({...awarded, reward_breakdown: invalid});
    assert.equal(historic.awarded_xp, 20);
    assert.equal(historic.reward_breakdown, undefined);
  }
  assert.equal(parseMemberNavigationAttempt({...noReward, reward_breakdown: detail}).reward_breakdown, undefined);
  assert.equal(
    parseMemberNavigationAttempt({ ...liveEnded, awarded_xp: null }).awarded_xp,
    null,
  );
  for (const invalid of [
    { ...attempt(), reward_status: "NO_REWARD", awarded_xp: 0 },
    { ...replayEnded, reward_status: "AWARDED", awarded_xp: 20 },
    { ...replayEnded, reward_status: "NO_REWARD", awarded_xp: 20 },
    { ...liveEnded, reward_status: "AWARDED", awarded_xp: 0 },
    { ...liveEnded, reward_status: "AWARDED", awarded_xp: 0.5 },
    { ...liveEnded, awarded_xp: 20 },
  ])
    assert.throws(() => parseMemberNavigationAttempt(invalid));
  response.next_cursor = 13;
  await assert.rejects(
    client.history({ before: 12 }),
    (error) => error.kind === "contract",
  );

  const bundle = parseMemberGuidanceBundle(rawBundle(), attempt());
  assert.equal(bundle.geometry.length, 4); // Shared endpoints must not shift source guide anchors.
  assert.equal(bundle.guides[1].geometry_index, 3);
  assert.equal(memberRouteFromBundle(bundle).left_turn_count, null);
  assert.equal(memberRouteFromBundle(bundle).congestion, null);
  // Both cases are accepted by the backend's independent section/guide tolerances.
  for (const [sectionDistance, guideDistance] of [
    [101, 101],
    [99, 98],
  ]) {
    const rounded = rawBundle();
    rounded.raw_route.sections[0].distance = sectionDistance;
    rounded.guides.at(-1).route_distance_m = guideDistance;
    const parsed = parseMemberGuidanceBundle(rounded, attempt());
    assert.equal(parsed.distance_m, 100); // Keep the server's planned distance.
    assert.equal(parsed.guides.at(-1).route_distance_m, guideDistance);
  }
  for (const [sectionDistance, guideDistance] of [
    [102, 102],
    [98, 98],
    [100, 101],
    [100, 98],
  ]) {
    const invalid = rawBundle();
    invalid.raw_route.sections[0].distance = sectionDistance;
    invalid.guides.at(-1).route_distance_m = guideDistance;
    assert.throws(() => parseMemberGuidanceBundle(invalid, attempt()));
  }
  assert.throws(() =>
    parseMemberGuidanceBundle(
      { ...rawBundle(), stored_route_version: 2 },
      attempt(),
    ),
  );
  assert.throws(() =>
    parseMemberGuidanceBundle({ ...rawBundle(), route_version: 2 }, attempt()),
  );
  const wrongAnchor = rawBundle();
  wrongAnchor.guides[1].geometry_index = 1;
  assert.throws(() => parseMemberGuidanceBundle(wrongAnchor, attempt()));
  assert.throws(() =>
    parseMemberNavigationAttempt({ ...attempt(), distance_kind: "ACTUAL" }),
  );
  assert.throws(() =>
    parseMemberNavigationAttempt({ ...attempt(), reward_status: "AWARDED" }),
  );
  assert.throws(() =>
    parseMemberNavigationAttempt(end(attempt(), "ARRIVAL_ESTIMATED")),
  );

  const live = attempt({ location_source: "LIVE", state: "NAVIGATING" });
  assert.equal(browserVehicleCourse({ speed: 12, heading: 359.8, accuracy: 5 }), 0);
  assert.equal(browserVehicleCourse({ speed: 0, heading: 92, accuracy: 5 }), undefined);
  assert.equal(browserVehicleCourse({ speed: 12, heading: 92, accuracy: 29 }), undefined);
  const route = parseMemberGuidanceBundle(rawBundle(live), live);
  const plan = browserRouteProgress(route);
  // 30 metres from the route at startup requires a reroute after consecutive fixes.
  assert.equal(plan.project({ ...fix, latitude: 0.00027, longitude: 0.0005 }, 90, true).status, "off-route");
  const returning = browserRouteProgress({ ...route, geometry: [...route.geometry, ...[...route.geometry].reverse()] });
  const crossing = { ...fix, longitude: 0.0003, latitude: 0, accuracy_m: 3 };
  assert.equal(returning.project(crossing).status, "uncertain");
  assert.equal(returning.project(crossing, 270).heading, 270);
  const curved = browserRouteProgress({ ...route, geometry: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.001 }, { latitude: 0.001, longitude: 0.001 },
  ] });
  assert.equal(curved.pointAt(70).latitude, 0);
  assert.equal(curved.pointAt(140).longitude, 0.001);
  assert.deepEqual(curved.pointAt(1000), { latitude: 0.001, longitude: 0.001 });
  const next = attempt({
    location_source: "LIVE",
    route_version: 2,
    reroute_generation: 1,
    search_id: "search-two",
    route_id: "route-two",
  });
  response = {
    request_id: "stable-reroute-id",
    attempt: next,
    bundle: rawBundle(next),
  };
  const rerouted = await client.reroute(live, {
    request_id: "stable-reroute-id",
    fix,
  });
  assert.equal(rerouted.attempt.route_version, 2);
  assert.equal(rerouted.bundle.stored_route_version, 1);
  assert.equal(calls.at(-1).body.generation, 0);
  assert.equal(calls.at(-1).body.route_version, 1);
  await client.reroute(live, { request_id: "stable-reroute-id", fix, course_deg: 90 });
  assert.equal(Object.hasOwn(calls.at(-1).body, "course_deg"), false);
  await client.reroute({ ...live, state: "READY", supports_reroute_course: true }, {
    request_id: "stable-reroute-id", fix, course_deg: 0,
  });
  assert.equal(calls.at(-1).body.course_deg, 0);
  response.request_id = "older-request";
  await assert.rejects(
    client.reroute(live, { request_id: "stable-reroute-id", fix }),
    (error) => error.kind === "contract",
  );
  await assert.rejects(
    client.reroute(attempt(), { request_id: "replay-reroute", fix }),
  );

  response = end(next, "ABORTED");
  const aborted = await client.finish(live, { outcome: "ABORTED" });
  assert.equal(aborted.route_version, 2); // Cancel is allowed to close a newly applied reroute.
  response = end(attempt({ state: "NAVIGATING" }), "REPLAY_FINISHED");
  await client.finish(attempt({ state: "NAVIGATING" }), {
    outcome: "REPLAY_FINISHED",
  });
  assert.deepEqual(calls.at(-1).body, {
    route_version: 1,
    outcome: "REPLAY_FINISHED",
  });
  await assert.rejects(
    client.finish(attempt(), {
      outcome: "ARRIVAL_ESTIMATED",
      fixes: [fix, fix, fix],
    }),
  );

  const controller = new AbortController();
  let resolve;
  const delayed = createMemberNavigationClient(
    () => new Promise((r) => (resolve = r)),
  );
  const pending = delayed.get("attempt-one", controller.signal);
  controller.abort();
  resolve(attempt());
  await assert.rejects(pending, (error) => error.name === "AbortError");
  const unauthorized = new ApiError("http", "로그인이 필요해요", {
    status: 401,
  });
  const rejected = createMemberNavigationClient(async () => {
    throw unauthorized;
  });
  await assert.rejects(rejected.active(), (error) => error === unauthorized);
  console.log(
    "PASS member navigation: stable requests, owner-scoped routes, history pagination, bundle versions/anchors, replay separation, reroute, finish, abort and auth errors",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

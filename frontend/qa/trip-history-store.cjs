// No device or server calls: test the persisted data, isolation and receipt lifecycle.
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
  TripHistoryStore,
  newTripHistoryId,
} = require("../src/lib/tripHistory.ts");
const { BrowserUserSession } = require("../src/auth/BrowserUserSession.ts");

function fakeStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return [...map.keys()][i] ?? null;
    },
    getItem(k) {
      return map.get(k) ?? null;
    },
    setItem(k, v) {
      map.set(k, v);
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}
const storage = fakeStorage(),
  device = new TripHistoryStore("native.first", () => storage);
const trip = (time) => ({
  id: newTripHistoryId(),
  endedAt: time,
  originName: "출발",
  destinationName: "도착",
  route: {
    label: "선택 경로",
    duration_sec: 600,
    distance_m: 3200,
    left_turn_count: null,
    uturn_count: 0,
    id: "route-id",
    geometry: [{ latitude: 1, longitude: 2 }],
  },
  finish: {
    locationSource: "LIVE",
    usedReplay: false,
    replayEndReached: false,
    progress: 0.7,
    elapsedSec: 8,
    selfReportAvailable: true,
  },
  claim: { token: "claim-secret" },
  search_id: "old-search",
});
const live = trip(100),
  mixed = trip(200);
mixed.finish.usedReplay = true;
const receipt = {
  xp: 105,
  level: 2,
  avatar_stage: "입문",
  awarded_xp: 20,
  already_completed: false,
  previousLevel: 1,
  completed_sessions: 5,
  achievements: ["비공개 업적"],
  notice: "account data",
};
assert(device.saveTrip(live));
assert(device.saveTrip(mixed));
assert(
  device.saveTrip({ ...live, endedAt: 500, destinationName: "중복 입력" }),
);
assert.equal(device.saveReward(mixed.id, receipt), false);
assert(device.saveReward(live.id, receipt));
assert(
  device.saveReward(live.id, {
    ...receipt,
    awarded_xp: 0,
    already_completed: true,
  }),
);
const entries = new TripHistoryStore(
  "native.first",
  () => storage,
).getSnapshot().entries;
assert.deepEqual(
  entries.map((e) => e.id),
  [mixed.id, live.id],
);
assert.equal(entries[1].destinationName, "도착");
assert.equal(entries[1].reward.awarded_xp, 20);
assert.equal(entries[1].route.left_turn_count, null);
assert(!entries[0].reward);
for (let i = 0; i < storage.length; i++) {
  assert.doesNotMatch(
    storage.getItem(storage.key(i)),
    /geometry|latitude|longitude|claim-secret|search_id|route-id|selfReportAvailable|비공개 업적|account data/,
  );
}
const other = new TripHistoryStore("native.second", () => storage);
assert.deepEqual(other.getSnapshot().entries, []);
assert(!other.saveReward(live.id, receipt));
const corruptKey = "driveup.trip-history.v1.native.first." + newTripHistoryId();
storage.setItem(corruptKey, "broken");
device.refresh();
assert.equal(device.getSnapshot().entries.length, 2);
assert(device.getSnapshot().storageError);
storage.removeItem(corruptKey);
for (let i = 0; i < 50; i++) assert(device.saveTrip(trip(300 + i)));
assert.equal(storage.length, 50);
assert(!device.saveReward(live.id, receipt));
const blocked = new TripHistoryStore("device", () => {
  throw Error("blocked");
});
assert(!blocked.saveTrip(live));
assert(blocked.getSnapshot().storageError);
const noOwner = new TripHistoryStore("session.a", null);
assert(noOwner.saveTrip(live));
assert.equal(
  new TripHistoryStore("session.b", null).getSnapshot().entries.length,
  0,
);

(async () => {
  const ok = async () =>
    new Response(
      JSON.stringify({
        left_turn: 2,
        uturn: 2,
        congestion: 2,
        max_extra_minutes: 10,
      }),
    );
  const auth = new BrowserUserSession("http://127.0.0.1:8011", ok);
  const a = {
    provider: "https://identity.example",
    userId: newTripHistoryId(),
  };
  const b = { ...a, userId: newTripHistoryId() };
  await auth.acceptToken("a.token.1", a);
  const owner = auth.api.getLocalHistoryScope();
  assert.match(owner, /^account\.[0-9a-f]{64}$/);
  auth.signOut();
  assert.equal(auth.api.getLocalHistoryScope(), null);
  await auth.acceptToken("a.token.2", a);
  assert.equal(auth.api.getLocalHistoryScope(), owner);
  await auth.acceptToken("b.token", b);
  assert.notEqual(auth.api.getLocalHistoryScope(), owner);
  await auth.acceptToken("test.unknown.token");
  assert.match(auth.api.getLocalHistoryScope(), /^session\./);
  console.log(
    "PASS local history: minimal storage, immutable finish, reward update, per-owner isolation, unavailable storage, retention",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

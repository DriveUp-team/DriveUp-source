const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const compiled = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../src/map/vehicleMotion.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
const output = { exports: {} };
vm.runInNewContext(compiled, { exports: output.exports });
const { normalizeHeading, shortestRotation, bearingBetween, nextVehiclePose } =
  output.exports;
assert.equal(normalizeHeading(-1), 359);
assert.equal(shortestRotation(359, 1), 361);
assert.equal(shortestRotation(1, 359), -1);
assert.equal(shortestRotation(720, 90), 810);
assert(
  Math.abs(
    bearingBetween(
      { latitude: 37, longitude: 127 },
      { latitude: 37, longitude: 127.001 },
    ) - 90,
  ) < 0.01,
);
const fix = {
  latitude: 37,
  longitude: 127,
  timestamp: 10000,
  accuracyM: 6,
  speedMps: 8,
  bearingDeg: 359,
  source: "REPLAY",
};
const first = nextVehiclePose(null, fix, 10000);
const second = nextVehiclePose(
  first,
  { ...fix, timestamp: 11000, bearingDeg: 1 },
  11000,
);
assert.equal(second.rotationDeg, 361);
assert.equal(
  nextVehiclePose(
    second,
    { ...fix, timestamp: 12000, speedMps: 0, bearingDeg: 200 },
    12000,
  ).rotationDeg,
  361,
);
for (const bad of [
  { latitude: NaN },
  { longitude: 181 },
  { accuracyM: 60 },
  { timestamp: 9000 },
  { timestamp: 99999 },
])
  assert.equal(
    nextVehiclePose(second, { ...fix, timestamp: 12000, ...bad }, 12000),
    null,
  );
assert.equal(nextVehiclePose(null, fix, 16000), null);
const derived = nextVehiclePose(
  first,
  { ...fix, timestamp: 12000, longitude: 127.0001, bearingDeg: null },
  12000,
);
assert(Math.abs(derived.bearingDeg - 90) < 0.01);
console.log(
  "PASS: heading wrap, shortest rotation, low-speed hold, trajectory bearing, stale/invalid/poor position rejection",
);

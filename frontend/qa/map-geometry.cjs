// Pure coordinate-contract regression; no browser SDK and no external requests.
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const compiled = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../src/map/geometry.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const output = { exports: {} };
vm.runInNewContext(compiled, { exports: output.exports });
const { validGeometry, drawableRoutes } = output.exports;
const valid = [
  { latitude: 37.5, longitude: 127 },
  { latitude: 37.51, longitude: 127.02 },
];
assert(validGeometry(valid));
for (const data of [
  null,
  [],
  [valid[0]],
  [valid[0], valid[0]],
  [{ latitude: 127, longitude: 37 }, valid[0]],
  [valid[0], { latitude: NaN, longitude: 127 }],
  [valid[0], { latitude: 37, longitude: Infinity }],
  [valid[0], { latitude: 37, longitude: 181 }],
  [valid[0], { latitude: "37", longitude: 127 }],
])
  assert.equal(validGeometry(data), false);
const routes = [
  { id: "valid", geometry: valid },
  { id: "invalid", geometry: [valid[0], null, valid[1]] },
];
assert.deepEqual(
  Array.from(drawableRoutes(routes, "REPLAY"), (r) => r.id),
  ["valid"],
);
assert.equal(drawableRoutes(routes, "REAL")[0].geometry, valid);
assert.equal(drawableRoutes(routes, "MOCK").length, 0);
assert.equal(drawableRoutes(routes).length, 0);
console.log(
  "PASS: finite WGS84, whole-path rejection, missing/degenerate geometry and REAL/REPLAY source gating",
);

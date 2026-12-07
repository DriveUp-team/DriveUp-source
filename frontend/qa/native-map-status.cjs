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
const { nativeMapSdkFailure } = require("../src/map/nativeMapStatus.ts");
const status = {
  owner: "current",
  revision: 3,
  visible: true,
  ready: false,
  sdk: { phase: "FAILED", failed: true, error_kind: "AUTH", error_code: 401 },
};
assert.equal(nativeMapSdkFailure(status, "current", 3), true);
assert.equal(nativeMapSdkFailure(status, "different-owner", 3), null);
assert.equal(nativeMapSdkFailure(status, "current", 4), null);
assert.equal(
  nativeMapSdkFailure({ ...status, visible: false }, "current", 3),
  null,
);
assert.equal(
  nativeMapSdkFailure({ ...status, sdk: undefined }, "current", 3),
  null,
);
assert.equal(
  nativeMapSdkFailure(
    { ...status, sdk: { phase: "STARTING", failed: false } },
    "current",
    3,
  ),
  false,
);
assert.equal(
  nativeMapSdkFailure(
    { ...status, ready: true, sdk: { phase: "READY", failed: false } },
    "current",
    3,
  ),
  false,
);
assert.equal(
  nativeMapSdkFailure(
    { ...status, sdk: { phase: "READY", failed: false } },
    "current",
    3,
  ),
  null,
);
assert.equal(nativeMapSdkFailure(null, "current", 3), null);
console.log(
  "PASS native map diagnostics: explicit failure only, ready recovery, owner/version/visibility/legacy guards",
);

const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const compiled = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../src/lib/selectedReplay.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
(async () => {
  const calls = [];
  let resolvePrepare;
  const output = { exports: {} };
  vm.runInNewContext(compiled, {
    exports: output.exports,
    require: () => ({
      nativeRequest: (action, payload) => {
        calls.push({ action, payload });
        return action.endsWith("prepare")
          ? new Promise((resolve) => {
              resolvePrepare = resolve;
            })
          : Promise.resolve({ opened: true });
      },
    }),
  });
  const open = output.exports.openSelectedReplay;
  const first = new AbortController();
  const late = open("search-a", "route-a", first.signal);
  first.abort();
  resolvePrepare({ ticket: "old" });
  await late;
  assert.equal(calls.length, 1); // No late screen launch.
  const next = open("search-b", "route-b", new AbortController().signal);
  resolvePrepare({ ticket: "current" });
  await next;
  assert.equal(calls[1].payload.search_id, "search-b");
  assert.equal(calls[1].payload.route_id, "route-b");
  assert.equal(calls[1].payload.route_version, 1);
  assert.equal(calls[2].action, "replay.guidance.open");
  assert.equal(calls[2].payload.ticket, "current");
  const failed = open("search-c", "route-c", new AbortController().signal);
  resolvePrepare({});
  await assert.rejects(failed);
  assert.equal(calls.length, 4);
  console.log(
    "Selected REPLAY handoff: matching selection, cancellation, invalid preparation PASS (bridge double).",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

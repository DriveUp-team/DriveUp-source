// Only synthetic codes/challenges. No provider/credentials/network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
for (const ext of [".ts", ".tsx"])
  require.extensions[ext] = (module, file) =>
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
const { validateNativeAuthorize } = require("../dev/memberAuth.ts");
const {
  consumeNativeOAuthRelay,
} = require("../src/auth/nativeOAuthRelayTarget.ts");
const authOrigin = "https://synthetic.supabase.co";
const url = new URL(authOrigin + "/auth/v1/authorize");
url.searchParams.set("provider", "kakao");
url.searchParams.set("redirect_to", "http://127.0.0.1:5173/auth/callback");
url.searchParams.set("code_challenge", "a".repeat(43));
url.searchParams.set("code_challenge_method", "s256");
assert.equal(validateNativeAuthorize(url.href, authOrigin), url.href);
for (const [key, value] of [
  ["provider", "bad"],
  ["redirect_to", "https://attacker.invalid"],
  ["code_challenge", "short"],
  ["code_challenge_method", "plain"],
  ["access_token", "synthetic-do-not-allow"],
]) {
  const changed = new URL(url);
  changed.searchParams.set(key, value);
  assert.throws(() => validateNativeAuthorize(changed.href, authOrigin));
}
for (const value of [
  url.href.replace("synthetic.supabase.co", "attacker.invalid"),
  url.href + "#bad",
  url.href + "&provider=kakao",
])
  assert.throws(() => validateNativeAuthorize(value, authOrigin));
const now = 1_000_000;
function storage(value) {
  const map = new Map(
    value === null ? [] : [["driveup.native.oauth.v1", value]],
  );
  return {
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => map.delete(k),
    map,
  };
}
const valid = "http://127.0.0.1:5173/auth/callback?code=synthetic-code";
const s = storage(String(now));
assert.equal(
  consumeNativeOAuthRelay(valid, s, now),
  "driveup-local://auth/callback?code=synthetic-code",
);
assert.equal(s.map.size, 0);
assert.equal(consumeNativeOAuthRelay(valid, s, now), null);
assert.equal(consumeNativeOAuthRelay(valid, storage(null), now), null);
assert.equal(
  consumeNativeOAuthRelay(
    valid.replace("127.0.0.1", "attacker.invalid"),
    storage(String(now)),
    now,
  ),
  null,
);
for (const [href, time] of [
  [valid + "&code=second", now],
  [valid + "#access_token=no", now],
  [valid + "&extra=not-allowed", now],
  [valid, now - 600001],
  [valid, now + 1],
  ["http://127.0.0.1:5173/auth/callback?error=access_denied", now],
])
  assert.equal(
    consumeNativeOAuthRelay(href, storage(String(time)), now),
    "driveup-local://auth/callback?error=access_denied",
  );
console.log(
  "PASS native OAuth relay allowlist, PKCE, callback isolation/expiry/single-use (synthetic)",
);

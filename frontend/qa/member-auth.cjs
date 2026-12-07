// Local transport doubles only: no real accounts, tokens, or provider requests.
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
const { publicMemberAuthConfig } = require("../dev/memberAuth.ts");
const { BrowserUserSession } = require("../src/auth/BrowserUserSession.ts");
const prefs = { left_turn: 2, uturn: 3, congestion: 2, max_extra_minutes: 10 };
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status });

async function main() {
  const config = publicMemberAuthConfig(
    [
      "SUPABASE_URL=https://synthetic.supabase.co",
      "SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic",
      "KAKAO_REST_API_KEY=DO_NOT_EXPOSE",
      "KAKAO_NATIVE_APP_KEY=DO_NOT_EXPOSE",
      "SUPABASE_SERVICE_ROLE_KEY=DO_NOT_EXPOSE",
      "DRIVEUP_DB_PATH=DO_NOT_EXPOSE",
    ].join("\n"),
  );
  assert.deepEqual(Object.keys(config).sort(), ["publishable_key", "url"]);
  assert.ok(!JSON.stringify(config).includes("DO_NOT_EXPOSE"));
  for (const bad of [
    "SUPABASE_URL=http://synthetic.supabase.co\nSUPABASE_PUBLISHABLE_KEY=sb_publishable_x",
    "SUPABASE_URL=https://synthetic.supabase.co\nSUPABASE_PUBLISHABLE_KEY=sb_secret_x",
    "SUPABASE_URL=https://user:pass@synthetic.supabase.co\nSUPABASE_PUBLISHABLE_KEY=sb_publishable_x",
  ])
    assert.throws(() => publicMemberAuthConfig(bad));

  let authorized = true,
    capability = true,
    pending;
  const calls = [];
  const session = new BrowserUserSession(
    "http://127.0.0.1:5173/account",
    async (url, init) => {
      calls.push({ url, init });
      assert.equal(
        new Headers(init.headers).get("Authorization"),
        "Bearer synthetic.member.token",
      );
      if (!authorized) return json({}, 401);
      if (url.endsWith("/preferences")) return json(prefs);
      if (url.endsWith("/preview-status"))
        return json({ member_navigation: capability });
      if (url.includes("/navigation/sessions")) {
        if (pending === "wait")
          return new Promise((resolve) => {
            pending = resolve;
          });
        return json({ items: [], next_cursor: null });
      }
      throw new Error("Unexpected request");
    },
  );
  assert.equal(session.api.navigation, undefined);
  await session.acceptToken("synthetic.member.token");
  assert.ok(session.api.navigation);
  assert.deepEqual(await session.api.navigation.history(), {
    items: [],
    next_cursor: null,
  });
  assert.equal(
    calls.at(-1).url,
    "http://127.0.0.1:5173/account/api/v1/navigation/sessions?limit=20",
  );
  assert.equal(calls.at(-1).init.cache, "no-store");
  assert.equal(calls.at(-1).init.redirect, "error");

  const oldClient = session.api.navigation;
  pending = "wait";
  const history = oldClient.history();
  await new Promise((resolve) => setImmediate(resolve));
  session.signOut();
  assert.equal(session.api.navigation, undefined);
  pending(json({ items: [], next_cursor: null }));
  await assert.rejects(history, (error) => error.name === "AbortError");
  await assert.rejects(oldClient.history());

  pending = undefined;
  await session.acceptToken("synthetic.member.token");
  authorized = false;
  await assert.rejects(session.api.navigation.history());
  assert.equal(session.getSnapshot().status, "signed_out");
  assert.equal(session.api.navigation, undefined);

  authorized = true;
  capability = false;
  await session.acceptToken("synthetic.member.token");
  assert.equal(session.getSnapshot().status, "ready");
  assert.equal(session.api.navigation, undefined);
  assert.deepEqual(await session.api.getPreferences(), prefs);
  console.log(
    "PASS: public auth config allowlist; member capability; authenticated history; no credential storage; logout/401/stale response isolation",
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Synthetic provider only. No real OAuth accounts, credentials or external writes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const { createHash } = require("node:crypto");
const { chromium } = require("playwright");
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
const { BrowserUserSession } = require("../src/auth/BrowserUserSession.ts");
const { SocialAuthClient } = require("../src/auth/SocialAuthClient.ts");
const config = {
  url: "https://unit-test.supabase.co",
  publishable_key: "sb_publishable_test",
};
const pref = (n) => ({
  left_turn: n,
  uturn: 3,
  congestion: 2,
  max_extra_minutes: 10,
});
const json = (data) => new Response(JSON.stringify(data));
async function units() {
  const values = new Map(),
    calls = [];
  const storage = {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
  };
  let enabled = false,
    verified = false,
    rejectVerify = false,
    release;
  const fetcher = async (url, init = {}) => {
    calls.push([url, init]);
    if (url.endsWith("/health"))
      return json({ authentication: "SUPABASE_USER" });
    if (url.endsWith("/config")) return json(config);
    if (url.endsWith("/preview-status"))
      return json({ member_navigation: false });
    if (url.endsWith("/settings"))
      return json({ external: { google: enabled, kakao: enabled } });
    if (url.includes("grant_type=pkce"))
      return json({
        access_token: "test.a.token",
        refresh_token: "unused.refresh",
      });
    if (url.endsWith("/preferences")) {
      if (release === "wait") await new Promise((r) => (release = r));
      verified = true;
      return rejectVerify ? new Response("{}", { status: 401 }) : json(pref(4));
    }
    if (url.includes("/logout")) return new Response(null, { status: 204 });
    throw Error("Unexpected synthetic call");
  };
  const session = new BrowserUserSession(
    "http://127.0.0.1:5181/account",
    fetcher,
  );
  const client = new SocialAuthClient(
    session,
    fetcher,
    storage,
    "http://127.0.0.1:5181",
  );
  await assert.rejects(client.start("google"), /아직 설정/);
  assert.equal(values.size, 0);
  enabled = true;
  const url = new URL(await client.start("kakao"));
  assert.equal(url.searchParams.get("provider"), "kakao");
  assert.equal(
    url.searchParams.get("redirect_to"),
    "http://127.0.0.1:5181/auth/callback",
  );
  const [key, raw] = [...values][0],
    pending = JSON.parse(raw);
  assert.equal(
    url.searchParams.get("code_challenge"),
    createHash("sha256").update(pending.verifier).digest("base64url"),
  );
  assert.equal(url.searchParams.get("code_challenge_method"), "s256");
  assert.ok(!url.href.includes(pending.verifier));
  let cleared = false;
  await client.finishCallback(
    "http://127.0.0.1:5181/auth/callback?code=synthetic-code",
    () => (cleared = true),
  );
  assert.ok(cleared && verified);
  assert.equal(values.size, 0);
  assert.equal(session.getSnapshot().status, "ready");
  const exchange = calls.find(([u]) => u.includes("grant_type=pkce"));
  assert.deepEqual(JSON.parse(exchange[1].body), {
    auth_code: "synthetic-code",
    code_verifier: pending.verifier,
  });
  await client.signOut();
  assert.equal(session.getSnapshot().status, "signed_out");
  assert.ok(calls.some(([u]) => u.includes("logout?scope=local")));
  const count = calls.length;
  await assert.rejects(
    client.finishCallback(
      "http://127.0.0.1:5181/auth/callback?code=replay",
      () => {},
    ),
    /만료/,
  );
  assert.equal(calls.length, count);
  values.set(key, JSON.stringify({ ...pending, created: Date.now() - 610000 }));
  await assert.rejects(
    client.finishCallback(
      "http://127.0.0.1:5181/auth/callback?code=expired",
      () => {},
    ),
    /만료/,
  );
  assert.equal(calls.length, count);
  await client.start("google");
  await assert.rejects(
    client.finishCallback(
      "http://127.0.0.1:5181/auth/callback?error=access_denied&error_description=private",
      () => {},
    ),
    /취소/,
  );
  assert.equal(values.size, 0);
  await client.start("google");
  rejectVerify = true;
  await assert.rejects(
    client.finishCallback(
      "http://127.0.0.1:5181/auth/callback?code=bad",
      () => {},
    ),
  );
  assert.equal(session.getSnapshot().status, "signed_out");
  rejectVerify = false;
  await client.start("google");
  release = "wait";
  const late = client.finishCallback(
    "http://127.0.0.1:5181/auth/callback?code=late",
    () => {},
  );
  while (typeof release !== "function")
    await new Promise((r) => setTimeout(r, 1));
  client.cancel();
  release();
  await late;
  assert.equal(session.getSnapshot().status, "signed_out");
  assert.equal(values.size, 0);
  console.log(
    "PASS: PKCE challenge, disabled provider, verified session, replay/expiry/cancel, failed verification, stale response, local logout; synthetic transports",
  );
}
async function ui() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      }),
      errors = [];
    let devSocketErrors = 0;
    page.on("pageerror", (e) => {
      // Vite 8 HMR can send after its socket closes during full OAuth navigation.
      // Only exclude this exact dev-runtime stack; application errors still fail.
      if (
        e.message === "Cannot read properties of undefined (reading 'send')" &&
        e.stack
          .split("\n")
          .slice(1)
          .every((line) => line.includes("/@vite/client:"))
      ) {
        devSocketErrors++;
      } else if (errors.length < 10) errors.push(e.message);
    });
    const origin = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173";
    let enabled = false,
      active = "google",
      logouts = 0,
      exchanges = 0,
      accountCalls = 0;
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.pathname === "/account/health")
        return route.fulfill({ json: { authentication: "SUPABASE_USER" } });
      if (url.pathname === "/auth-check/config")
        return route.fulfill({ json: config });
      if (url.hostname === "unit-test.supabase.co") {
        if (url.pathname.endsWith("/settings"))
          return route.fulfill({
            json: { external: { google: enabled, kakao: enabled } },
          });
        if (url.pathname.endsWith("/authorize")) {
          active = url.searchParams.get("provider");
          return route.fulfill({
            contentType: "text/html",
            body: `<script>location.replace(${JSON.stringify(origin + "/auth/callback?code=synthetic-" + active)})</script>`,
          });
        }
        if (url.pathname.endsWith("/token")) {
          exchanges++;
          assert.equal(url.searchParams.get("grant_type"), "pkce");
          assert.match(req.postDataJSON().code_verifier, /^[A-Za-z0-9_-]{43}$/);
          return route.fulfill({
            json: {
              access_token: "test." + active + ".token",
              refresh_token: "unused.refresh",
            },
          });
        }
        if (url.pathname.endsWith("/logout")) {
          logouts++;
          return route.fulfill({ status: 204 });
        }
      }
      if (!["127.0.0.1", "localhost"].includes(url.hostname))
        return route.abort();
      if (url.pathname === "/auth/callback") {
        const response = await route.fetch({
          url: origin + "/qa/social-auth-fixture.html",
        });
        return route.fulfill({ response });
      }
      if (url.pathname === "/account/api/v1/preferences") {
        accountCalls++;
        assert.equal(
          req.headers().authorization,
          "Bearer test." + active + ".token",
        );
        return route.fulfill({ json: pref(active === "google" ? 4 : 1) });
      }
      if (url.pathname === "/account/api/v1/preview-status")
        return route.fulfill({ json: { member_navigation: false } });
      return route.continue();
    });
    const entry = origin + "/qa/social-auth-fixture.html";
    await page.goto(entry);
    assert.equal(
      await page
        .getByRole("button", { name: "이메일로 로그인", exact: true })
        .count(),
      0,
    );
    await page
      .getByRole("button", { name: "Google로 로그인", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "아직 설정되지" })
      .waitFor();
    await page.getByRole("button", { name: /예시로 둘러보기/ }).click();
    await page.getByRole("button", { name: "출발지", exact: true }).waitFor();
    assert.equal(accountCalls, 0);
    enabled = true;
    for (const provider of ["google", "kakao"]) {
      await page.goto(entry);
      await page
        .getByRole("button", {
          name: provider === "google" ? "Google로 로그인" : "카카오로 로그인",
          exact: true,
        })
        .click();
      await page.getByRole("button", { name: "출발지", exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, "/");
      assert.equal(new URL(page.url()).search, "");
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page
        .getByRole("button", { name: "내 운전 성향", exact: true })
        .click();
      await page
        .getByRole("combobox", { name: "좌회전 부담", exact: true })
        .getByText(provider === "google" ? "매우 높음" : "낮음", {
          exact: true,
        })
        .waitFor();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page
        .getByRole("button", { name: "이전 화면으로", exact: true })
        .click();
      await page.getByRole("button", { name: "내 정보", exact: true }).click();
      await page.getByRole("button", { name: "로그아웃", exact: true }).click();
      await page
        .getByRole("button", { name: "Google로 로그인", exact: true })
        .waitFor();
      assert.equal(
        await page.evaluate(() =>
          [
            ...Object.values(localStorage),
            ...Object.values(sessionStorage),
          ].some(
            (v) =>
              v.includes(".token") ||
              v.includes("unused.refresh") ||
              v.includes("verifier"),
          ),
        ),
        false,
      );
    }
    assert.equal(exchanges, 2); // StrictMode must not exchange a code twice.
    assert.equal(logouts, 2);
    assert.deepEqual(errors, []);
    if (devSocketErrors)
      console.log(
        "NOTE: Vite HMR socket errors during synthetic full navigation excluded; application errors still checked",
      );
    console.log(
      "PASS: Google/Kakao redirect-callback UI, StrictMode single exchange, account preferences, logout, guest isolation, storage clearing; provider/API mocked",
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  await units();
  await ui();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

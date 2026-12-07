// No real credentials/provider calls. Unit transport doubles + local UI fixture.
const assert = require("node:assert/strict");
const { selectPreference } = require("./normal-flow.cjs");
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
const { BrowserUserSession } = require("../src/auth/BrowserUserSession.ts");
const prefs = (n) => ({
  left_turn: n,
  uturn: 3,
  congestion: 2,
  max_extra_minutes: 10,
});
const ok = (n) => new Response(JSON.stringify(prefs(n)), { status: 200 });
async function units() {
  let calls = [],
    fail = false,
    resolve;
  const fetcher = async (url, init) => {
    calls.push(init);
    return fail ? new Response("{}", { status: 401 }) : ok(2);
  };
  const s = new BrowserUserSession("http://127.0.0.1:8011", fetcher);
  await assert.rejects(s.api.getPreferences());
  assert.equal(calls.length, 0);
  await s.acceptToken("test.a.token");
  assert.equal(s.getSnapshot().status, "ready");
  assert.ok(!JSON.stringify(s.getSnapshot()).includes("token"));
  await s.api.savePreferences(prefs(4));
  assert.equal(
    new Headers(calls.at(-1).headers).get("Authorization"),
    "Bearer test.a.token",
  );
  fail = true;
  await assert.rejects(s.api.getPreferences());
  assert.equal(s.getSnapshot().status, "signed_out");
  const late = new BrowserUserSession(
    "http://127.0.0.1:8011",
    () => new Promise((r) => (resolve = r)),
  );
  const pending = late.acceptToken("test.a.token");
  late.signOut();
  resolve(ok(4));
  await assert.rejects(pending, (e) => e.name === "AbortError");
  assert.equal(late.getSnapshot().status, "signed_out");
  let bodyResolve;
  const slow = new BrowserUserSession("http://127.0.0.1:8011", async () =>
    ok(2),
  );
  await slow.acceptToken("test.a.token");
  slow.fetcher = async () => ({
    arrayBuffer: () => new Promise((r) => (bodyResolve = r)),
    status: 200,
    statusText: "OK",
    headers: new Headers(),
  });
  const read = slow.api.getPreferences();
  await new Promise((r) => setImmediate(r));
  slow.signOut();
  bodyResolve(new TextEncoder().encode(JSON.stringify(prefs(4))).buffer);
  await assert.rejects(read, (e) => e.name === "AbortError");
  for (const url of [
    "http://external.invalid",
    "https://user:pass@example.invalid",
    "https://example.invalid?token=x",
  ])
    assert.throws(() => new BrowserUserSession(url));
}
async function ui() {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const p = await browser.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const data = { A: prefs(2), B: prefs(1) };
    let saves = 0;
    await p.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      if (!["127.0.0.1", "localhost"].includes(u.hostname)) return r.abort();
      if (u.pathname === "/api/v1/preview-status")
        return r.fulfill({ json: { member_navigation: false } });
      if (u.pathname === "/api/v1/preferences") {
        const account =
          r.request().headers().authorization === "Bearer test.a.token"
            ? "A"
            : "B";
        if (r.request().method() === "PUT") {
          data[account] = r.request().postDataJSON();
          saves++;
        }
        return r.fulfill({ json: data[account] });
      }
      return r.continue();
    });
    await p.goto(
      (process.env.DRIVEUP_UI_URL || "http://127.0.0.1:5173") +
        "/qa/auth-fixture.html",
    );
    await p.evaluate(
      (pref) =>
        localStorage.setItem("driveup.preferences.http", JSON.stringify(pref)),
      prefs(4),
    );
    async function profile(account) {
      await p
        .getByRole("button", { name: "QA 계정 " + account, exact: true })
        .click();
      await p.getByRole("button", { name: /로그인 없이 시작하기/ }).click();
      await p.getByRole("button", { name: "내 정보", exact: true }).click();
      await p
        .getByRole("button", { name: "내 운전 성향", exact: true })
        .click();
    }
    await profile("A");
    const leftTurn = p.getByRole("combobox", {
      name: "좌회전 부담",
      exact: true,
    });
    await leftTurn.getByText("보통", { exact: true }).waitFor();
    await selectPreference(p, "좌회전 부담", "매우 높음");
    await p.getByRole("button", { name: "내 성향 저장", exact: true }).click();
    await p.getByRole("heading", { name: "내 정보", exact: true }).waitFor();
    assert.equal(saves, 1);
    await profile("B");
    await leftTurn.getByText("낮음", { exact: true }).waitFor();
    await p.getByRole("button", { name: "QA 로그아웃", exact: true }).click();
    await p.getByText("QA 로그인 전", { exact: true }).waitFor();
    assert.equal(await leftTurn.count(), 0);
    assert.equal(
      await p.evaluate(
        () =>
          JSON.parse(localStorage.getItem("driveup.preferences.http"))
            .left_turn,
      ),
      4,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: authenticated UI uses server preferences, saves to owner, remounts on account switch/logout; no provider calls",
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  await units();
  await ui();
  console.log(
    "PASS: token lifetime, 401, cancellation, delayed body and destination checks",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

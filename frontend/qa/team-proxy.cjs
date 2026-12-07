// Synthetic session only; never reads the user's access file.
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const session = "synthetic-team-session=proxy-test-only";
  const calls = [];
  const upstream = http.createServer((req, res) => {
    calls.push({ path: req.url, cookie: req.headers.cookie });
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Set-Cookie",
      "synthetic-upstream=must-not-reach-browser; HttpOnly",
    );
    res.end(JSON.stringify({ status: "ok" }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = upstream.address().port;
  const root = path.resolve(__dirname, "..");
  const server = spawn(
    process.execPath,
    [path.join(root, "node_modules/vite/bin/vite.js"), "--port", "5175"],
    {
      cwd: root,
      env: {
        ...process.env,
        DRIVEUP_API_PROXY: `http://127.0.0.1:${port}`,
        DRIVEUP_TEAM_SESSION_COOKIE: session,
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch("http://127.0.0.1:5175/health")).ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert(ready, "Test Vite server unavailable");
    for (const resource of [
      "/health",
      "/api/v1/preferences",
      "/account/health",
    ]) {
      const response = await fetch("http://127.0.0.1:5175" + resource);
      assert.equal((await response.json()).status, "ok");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(calls.at(-1).path, resource);
      assert.equal(calls.at(-1).cookie, session);
    }
    const client = await (
      await fetch("http://127.0.0.1:5175/@vite/client")
    ).text();
    assert(!client.includes(session));
    console.log(
      "PASS (synthetic upstream): server-only session injection, same-origin guest/account paths, response cookie isolation; real backend not tested",
    );
  } finally {
    server.kill();
    await new Promise((resolve) => upstream.close(resolve));
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

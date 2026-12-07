import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin, ProxyOptions } from "vite";

/** Explicit, loopback-only development input; never bundled into the product. */
export function handoffFiles(): Plugin {
  return {
    name: "driveup-private-handoff",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__handoff__/routes", async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          req.socket.remoteAddress ?? "",
        );
        const directory = process.env.DRIVEUP_HANDOFF_DIR;
        if (!loopback || req.method !== "GET" || !directory) {
          res.statusCode = 404;
          res.end(
            JSON.stringify({ error: "저장 응답 폴더가 연결되지 않았습니다." }),
          );
          return;
        }
        try {
          const [request, response] = await Promise.all(
            ["request-replay.json", "response-replay.json"].map((name) =>
              readFile(resolve(directory, "samples", name), "utf8").then(
                JSON.parse,
              ),
            ),
          );
          res.end(JSON.stringify({ request, response }));
        } catch {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              error: "전달받은 요청·응답 파일을 읽을 수 없습니다.",
            }),
          );
        }
      });
    },
  };
}

/** Session cookie is supplied only to the Node development proxy. */
export function teamProxy(target: string): ProxyOptions {
  const session = process.env.DRIVEUP_TEAM_SESSION_COOKIE;
  return {
    target,
    changeOrigin: true,
    ...(session ? { headers: { Cookie: session } } : {}),
    configure(proxy) {
      // Never expose an upstream Set-Cookie value to browser scripts or logs.
      proxy.on("proxyRes", (response) => {
        if (session) delete response.headers["set-cookie"];
      });
    },
  };
}

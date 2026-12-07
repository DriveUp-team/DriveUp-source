import { readFile } from "node:fs/promises";
import type { Plugin } from "vite";
import { renderNativeOAuthStart } from "./nativeOAuthStart";

export function validateNativeAuthorize(
  value: string,
  authOrigin: string,
): string {
  if (value.length > 4096) throw Error("Invalid authorize URL");
  const url = new URL(value);
  const keys = [
    "provider",
    "redirect_to",
    "code_challenge",
    "code_challenge_method",
  ];
  if (
    url.origin !== authOrigin ||
    url.protocol !== "https:" ||
    url.pathname !== "/auth/v1/authorize" ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((k) => !keys.includes(k)) ||
    keys.some((k) => url.searchParams.getAll(k).length !== 1) ||
    !["kakao", "google"].includes(url.searchParams.get("provider") ?? "") ||
    url.searchParams.get("redirect_to") !==
      "http://127.0.0.1:5173/auth/callback" ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code_challenge") ?? "") ||
    url.searchParams.get("code_challenge_method")?.toLowerCase() !== "s256"
  )
    throw Error("Invalid authorize URL");
  return url.href;
}

/** Only these two public Auth fields can cross the development boundary. */
export function publicMemberAuthConfig(text: string) {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(SUPABASE_URL|SUPABASE_PUBLISHABLE_KEY)\s*=\s*(.*?)\s*$/,
    );
    if (!match) continue;
    values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  const url = new URL(values.SUPABASE_URL ?? "");
  const key = values.SUPABASE_PUBLISHABLE_KEY ?? "";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !url.hostname.endsWith(".supabase.co") ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)
  )
    throw Error("Invalid public authentication configuration");
  return { url: url.origin, publishable_key: key };
}

/** Local opt-in only. Never import the root .env into a browser bundle. */
export function memberAuthConfig(): Plugin {
  return {
    name: "driveup-local-member-auth",
    apply: "serve",
    configureServer(server) {
      if (!process.env.DRIVEUP_AUTH_ENV_FILE) return;
      server.middlewares.use(async (req, res, next) => {
        if (req.url?.split("?")[0] === "/auth/native-start") {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("X-Content-Type-Options", "nosniff");
          const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
            req.socket.remoteAddress ?? "",
          );
          if (
            process.env.DRIVEUP_NATIVE_OAUTH_RELAY !== "true" ||
            !local ||
            req.headers.host !== "127.0.0.1:5173" ||
            (req.headers.origin &&
              req.headers.origin !== "http://127.0.0.1:5173") ||
            req.method !== "GET"
          ) {
            res.statusCode = 403;
            res.end("Local Android login is disabled.");
            return;
          }
          try {
            const incoming = new URL(req.url, "http://127.0.0.1:5173");
            if (
              incoming.searchParams.getAll("authorize").length !== 1 ||
              [...incoming.searchParams.keys()].some(
                (key) => key !== "authorize",
              )
            )
              throw Error();
            const config = publicMemberAuthConfig(
              await readFile(process.env.DRIVEUP_AUTH_ENV_FILE!, "utf8"),
            );
            const authorize = validateNativeAuthorize(
              incoming.searchParams.get("authorize") ?? "",
              config.url,
            );
            res.end(renderNativeOAuthStart(authorize));
          } catch {
            res.statusCode = 400;
            res.end(
              "Android login request is invalid. Return to DriveUp and retry.",
            );
          }
          return;
        }
        if (req.url?.split("?")[0] !== "/auth-check/config") return next();
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          req.socket.remoteAddress ?? "",
        );
        const host = req.headers.host ?? "";
        const allowedHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
        const allowedOrigin =
          !req.headers.origin || req.headers.origin === `http://${host}`;
        if (
          !loopback ||
          !allowedHost ||
          !allowedOrigin ||
          req.method !== "GET"
        ) {
          res.statusCode = 403;
          res.end(
            JSON.stringify({
              error: "Local authentication configuration only",
            }),
          );
          return;
        }
        try {
          const text = await readFile(
            process.env.DRIVEUP_AUTH_ENV_FILE!,
            "utf8",
          );
          res.end(JSON.stringify(publicMemberAuthConfig(text)));
        } catch {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              error: "Authentication configuration is unavailable",
            }),
          );
        }
      });
    },
  };
}

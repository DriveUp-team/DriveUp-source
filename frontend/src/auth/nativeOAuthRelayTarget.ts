export function consumeNativeOAuthRelay(
  href: string,
  storage: Storage,
  now = Date.now(),
): string | null {
  const url = new URL(href);
  if (
    url.origin !== "http://127.0.0.1:5173" ||
    url.pathname !== "/auth/callback"
  )
    return null;
  const marker = storage.getItem("driveup.native.oauth.v1");
  if (marker === null) return null;
  storage.removeItem("driveup.native.oauth.v1");
  const created = Number(marker);
  const code = url.searchParams.get("code");
  if (
    !Number.isFinite(created) ||
    now < created ||
    now - created > 10 * 60 * 1000 ||
    url.hash ||
    url.searchParams.getAll("code").length !== 1 ||
    url.searchParams.has("error") ||
    [...url.searchParams.keys()].some((key) => key !== "code") ||
    !code ||
    !/^[A-Za-z0-9_-]{1,4096}$/.test(code)
  )
    return "driveup-local://auth/callback?error=access_denied";
  return `driveup-local://auth/callback?code=${encodeURIComponent(code)}`;
}

import { BrowserUserSession } from "./BrowserUserSession";

export type SocialProvider = "google" | "kakao";
const pendingKey = "driveup.oauth.pkce.v1";
const maxAge = 10 * 60 * 1000;
type Config = { url: string; publishable_key: string };
type Pending = {
  verifier: string;
  created: number;
  redirect: string;
  provider: SocialProvider;
};
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Browser-only adapter. Persists only a short-lived PKCE verifier, never tokens. */
export class SocialAuthClient {
  private generation = 0;
  private config: Config | null = null;
  private access: string | null = null;
  private controller: AbortController | null = null;
  constructor(
    readonly session: BrowserUserSession,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly storage: Storage = sessionStorage,
    private readonly origin = location.origin,
  ) {
    session.subscribe(() => {
      if (session.getSnapshot().status === "signed_out") this.access = null;
    });
  }
  private async configure(signal: AbortSignal): Promise<Config> {
    const options = { signal, cache: "no-store", redirect: "error" } as const;
    const health = await this.fetcher("/account/health", options);
    if (!health.ok || (await health.json()).authentication !== "SUPABASE_USER")
      throw Error("로그인 서버 연결을 확인해 주세요.");
    const response = await this.fetcher("/auth-check/config", options);
    if (!response.ok) throw Error("로그인 설정을 불러오지 못했어요.");
    const data = await response.json();
    const url = new URL(data.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      !url.hostname.endsWith(".supabase.co") ||
      typeof data.publishable_key !== "string" ||
      !data.publishable_key.startsWith("sb_publishable_")
    )
      throw Error("로그인 서버 설정을 확인해 주세요.");
    this.config = { url: url.origin, publishable_key: data.publishable_key };
    return this.config;
  }
  cancel(): void {
    ++this.generation;
    this.controller?.abort();
    this.controller = null;
    this.storage.removeItem(pendingKey);
    this.session.signOut();
  }
  async start(provider: SocialProvider): Promise<string | null> {
    this.cancel();
    if (provider !== "google" && provider !== "kakao")
      throw Error("지원하지 않는 로그인입니다.");
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const config = await this.configure(controller.signal);
      const settings = await this.fetcher(config.url + "/auth/v1/settings", {
        headers: { apikey: config.publishable_key },
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
      });
      if (!settings.ok) throw Error("로그인 제공자 설정을 확인하지 못했어요.");
      if ((await settings.json()).external?.[provider] !== true)
        throw Error(
          `${provider === "google" ? "Google" : "카카오"} 로그인을 지금 사용할 수 없어요. 다른 로그인 방법을 선택해 주세요.`,
        );
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier),
          ),
        ),
      );
      if (generation !== this.generation) return null;
      const redirect = this.origin + "/auth/callback";
      this.storage.setItem(
        pendingKey,
        JSON.stringify({ verifier, redirect, provider, created: Date.now() }),
      );
      const url = new URL(config.url + "/auth/v1/authorize");
      url.search = new URLSearchParams({
        provider,
        redirect_to: redirect,
        code_challenge: challenge,
        code_challenge_method: "s256",
      }).toString();
      return url.href;
    } catch (error) {
      if (generation !== this.generation) return null;
      this.storage.removeItem(pendingKey);
      throw error;
    } finally {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
    }
  }
  /** Called once at bootstrap, outside React effects/StrictMode. Clears URL before IO. */
  async finishCallback(href: string, clearUrl: () => void): Promise<void> {
    const url = new URL(href);
    if (url.origin !== this.origin || url.pathname !== "/auth/callback") return;
    clearUrl();
    const raw = this.storage.getItem(pendingKey);
    this.storage.removeItem(pendingKey);
    this.controller?.abort();
    const generation = ++this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    this.session.signOut();
    try {
      const code = url.searchParams.get("code");
      if (url.searchParams.has("error") || url.hash)
        throw Error(
          "로그인이 취소되었거나 완료되지 않았어요. 다시 시도해 주세요.",
        );
      let pending: Pending | null = null;
      try {
        pending = JSON.parse(raw || "null");
      } catch {
        /* Invalid local flow. */
      }
      if (
        !code ||
        code.length > 4096 ||
        !pending ||
        !["google", "kakao"].includes(pending.provider) ||
        typeof pending.created !== "number" ||
        !Number.isFinite(pending.created) ||
        pending.created > Date.now() ||
        Date.now() - pending.created > maxAge ||
        pending.redirect !== this.origin + "/auth/callback" ||
        typeof pending.verifier !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(pending.verifier)
      )
        throw Error(
          "로그인 요청이 만료되었어요. 같은 창에서 다시 로그인해 주세요.",
        );
      const config = await this.configure(controller.signal);
      const response = await this.fetcher(
        config.url + "/auth/v1/token?grant_type=pkce",
        {
          method: "POST",
          headers: {
            apikey: config.publishable_key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            auth_code: code,
            code_verifier: pending.verifier,
          }),
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
        },
      );
      const data = await response.json().catch(() => ({}));
      if (generation !== this.generation) return;
      if (!response.ok || typeof data.access_token !== "string")
        throw Error("로그인 확인에 실패했어요. 다시 로그인해 주세요.");
      await this.session.acceptToken(data.access_token, {
        provider: config.url,
        userId: data.user?.id,
      });
      if (
        generation === this.generation &&
        this.session.getSnapshot().status === "ready"
      )
        this.access = data.access_token;
    } catch (error) {
      if (generation !== this.generation) return;
      this.session.signOut();
      throw error;
    } finally {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
    }
  }
  async signOut(): Promise<void> {
    const previous = this.access;
    this.cancel();
    if (!previous || !this.config) return;
    try {
      const response = await this.fetcher(
        this.config.url + "/auth/v1/logout?scope=local",
        {
          method: "POST",
          headers: {
            apikey: this.config.publishable_key,
            Authorization: "Bearer " + previous,
          },
          cache: "no-store",
          redirect: "error",
        },
      );
      if (!response.ok) throw Error();
    } catch {
      throw Error(
        "이 화면에서는 로그아웃했지만 서버 로그아웃은 확인하지 못했어요.",
      );
    }
  }
}

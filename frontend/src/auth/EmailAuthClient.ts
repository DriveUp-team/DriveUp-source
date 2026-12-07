import { BrowserUserSession } from "./BrowserUserSession";

type PublicConfig = { url: string; publishable_key: string };

/** Runtime public config, direct provider login; no password/token persistence. */
export class EmailAuthClient {
  private operation = 0;
  private pending: AbortController | null = null;
  private access: string | null = null;
  private config: PublicConfig | null = null;
  constructor(
    readonly session: BrowserUserSession,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    session.subscribe(() => {
      if (session.getSnapshot().status === "signed_out") this.access = null;
    });
  }
  private async getConfig(): Promise<PublicConfig> {
    if (this.config) return this.config;
    const health = await this.fetcher("/health", {
      cache: "no-store",
      redirect: "error",
    });
    if (!health.ok || (await health.json()).authentication !== "SUPABASE_USER")
      throw new Error("사용자 인증이 켜진 서버에 연결해야 합니다.");
    const response = await this.fetcher("/auth-check/config", {
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw new Error("로그인 서버 설정을 확인할 수 없습니다.");
    const data = await response.json();
    const url = new URL(data.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      typeof data.publishable_key !== "string" ||
      !data.publishable_key.startsWith("sb_publishable_")
    )
      throw new Error("로그인 서버 설정이 올바르지 않습니다.");
    this.config = { url: url.origin, publishable_key: data.publishable_key };
    return this.config;
  }
  async login(email: string, password: string): Promise<void> {
    const operation = ++this.operation;
    this.pending?.abort();
    this.session.signOut();
    const controller = new AbortController();
    this.pending = controller;
    try {
      const config = await this.getConfig();
      if (operation !== this.operation) return;
      const response = await this.fetcher(
        config.url + "/auth/v1/token?grant_type=password",
        {
          method: "POST",
          headers: {
            apikey: config.publishable_key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email: email.trim(), password }),
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
        },
      );
      password = "";
      const data = await response.json().catch(() => ({}));
      if (operation !== this.operation || controller.signal.aborted) return;
      if (!response.ok) {
        const code = data.code || data.error_code;
        throw new Error(
          code === "email_not_confirmed"
            ? "확인 메일의 링크를 확인한 뒤 로그인해 주세요."
            : code === "invalid_credentials"
              ? "이메일 또는 비밀번호를 확인해 주세요."
              : response.status === 429
                ? "요청이 많습니다. 잠시 후 다시 시도해 주세요."
                : "로그인에 실패했습니다. 연결과 입력값을 확인해 주세요.",
        );
      }
      if (typeof data.access_token !== "string")
        throw new Error("로그인 응답을 확인할 수 없습니다.");
      await this.session.acceptToken(data.access_token, {
        provider: config.url,
        userId: data.user?.id,
      });
      if (
        operation === this.operation &&
        this.session.getSnapshot().status === "ready"
      )
        this.access = data.access_token;
    } catch (error) {
      password = "";
      if (operation !== this.operation || controller.signal.aborted) return;
      throw error;
    } finally {
      if (this.pending === controller) this.pending = null;
    }
  }
  async signOut(): Promise<void> {
    ++this.operation;
    this.pending?.abort();
    this.pending = null;
    const previous = this.access;
    this.access = null;
    this.session.signOut();
    if (previous && this.config) {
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
        if (!response.ok) throw new Error();
      } catch {
        throw new Error(
          "이 화면에서는 로그아웃했지만 서버 로그아웃은 확인하지 못했습니다.",
        );
      }
    }
  }
}

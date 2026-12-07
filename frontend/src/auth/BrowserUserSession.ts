import { createHttpDriveUpApi } from "../api/http/httpDriveUpApi";
import { parseOnboardingState, parsePreferences, parseRoadAddress } from "../api/http/contract";
import { ApiError, abortError } from "../api/errors";
import { parseAvatarChoice } from "../api/avatar";
import type { DriveUpApi } from "../api/types";
import { isHistoryId, newTripHistoryId } from "../lib/tripHistory";
import { createMemberNavigationClient } from "../navigation/memberNavigation";

type Snapshot = {
  status: "signed_out" | "checking" | "ready";
  revision: number;
};

/** Token comes from a future login adapter. No token persistence or JWT decoding. */
export class BrowserUserSession {
  private token: string | null = null;
  private historyScope: string | null = null;
  private memberNavigation = false;
  private snapshot: Snapshot = { status: "signed_out", revision: 0 };
  private listeners = new Set<() => void>();
  private requests = new Set<AbortController>();
  readonly api: DriveUpApi;
  private readonly base: string;
  private readonly fetcher: typeof fetch;

  constructor(
    baseUrl: string,
    fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    const url = new URL(
      baseUrl,
      globalThis.location?.origin ?? "http://127.0.0.1",
    );
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost"].includes(url.hostname)
        ))
    )
      throw new Error("HTTPS 또는 로컬 서버 주소가 필요합니다.");
    this.base = url.toString().replace(/\/$/, "");
    this.fetcher = fetcher;
    const preview = createHttpDriveUpApi({
      baseUrl: this.base,
      fetchImpl: this.authorizedFetch,
    });
    const navigation = createMemberNavigationClient(
      this.requestAuthenticatedJson,
    );
    const session = this;
    this.api = {
      ...preview,
      source: { kind: "http", baseUrl: this.base, accountScoped: true },
      getLocalHistoryScope: () => this.historyScope,
      get navigation() {
        return session.memberNavigation && session.snapshot.status === "ready"
          ? navigation
          : undefined;
      },
      getPreferences: (options) =>
        this.scoped(() => preview.getPreferences(options)),
      getGrowth: (options) => this.scoped(() => preview.getGrowth!(options)),
      getAvatar: async ({ signal } = {}) =>
        parseAvatarChoice(
          await this.requestAuthenticatedJson("/api/v1/avatar", { signal }),
        ),
      chooseAvatar: async (kind, { signal } = {}) =>
        parseAvatarChoice(
          await this.requestAuthenticatedJson("/api/v1/avatar", {
            method: "PUT",
            signal,
            body: { avatar_kind: kind },
          }),
        ),
      getOnboarding: async ({ signal } = {}) =>
        parseOnboardingState(
          await this.requestAuthenticatedJson("/api/v1/onboarding", { signal }),
        ),
      finishOnboarding: async (value, { signal } = {}) =>
        parseOnboardingState(
          await this.requestAuthenticatedJson("/api/v1/onboarding", {
            method: "PUT",
            signal,
            body:
              value.action === "complete"
                ? {
                    action: value.action,
                    preferences: parsePreferences(value.preferences),
                  }
                : value,
          }),
        ),
      searchPlaces: (query, options) =>
        this.scoped(() => preview.searchPlaces(query, options)),
      getCurrentAddress: async (input, { signal } = {}) => {
        if (!("latitude" in input) || !Number.isFinite(input.latitude) ||
            !Number.isFinite(input.longitude) || Math.abs(input.latitude) > 90 ||
            Math.abs(input.longitude) > 180)
          throw new ApiError("contract", "현재 위치를 확인하지 못했어요.");
        return parseRoadAddress(await this.requestAuthenticatedJson("/api/v1/places/current-address", {
          method: "POST", body: { latitude: input.latitude, longitude: input.longitude }, signal,
        }));
      },
      analyzeRoutes: (request, options) =>
        this.scoped(() => preview.analyzeRoutes(request, options)),
      savePreferences: (value, options = {}) =>
        this.scoped(async () => {
          const response = await this.authorizedFetch(
            this.base + "/api/v1/preferences",
            {
              method: "PUT",
              signal: options.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(parsePreferences(value)),
            },
          );
          if (!response.ok)
            throw new ApiError("http", "성향을 저장하지 못했습니다.", {
              status: response.status,
            });
          return parsePreferences(await response.json());
        }),
    };
  }
  private async scoped<T>(work: () => Promise<T>): Promise<T> {
    const revision = this.snapshot.revision;
    const value = await work();
    if (revision !== this.snapshot.revision || this.snapshot.status !== "ready")
      throw abortError();
    return value;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private change(status: Snapshot["status"]) {
    this.snapshot = { status, revision: this.snapshot.revision + 1 };
    for (const listener of this.listeners) listener();
  }
  signOut = () => {
    this.token = null;
    this.historyScope = null;
    this.memberNavigation = false;
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
    this.change("signed_out");
  };
  /** Resolves only after server verification; superseded login attempts cannot win. */
  async acceptToken(
    token: string,
    identity?: { provider: string; userId: unknown },
  ): Promise<void> {
    this.signOut();
    if (!token || token.length > 8192 || !/^[A-Za-z0-9_.-]+$/.test(token))
      throw new ApiError("http", "유효한 로그인 토큰이 필요합니다.", {
        status: 401,
      });
    this.change("checking");
    const revision = this.snapshot.revision;
    const controller = new AbortController();
    this.requests.add(controller);
    try {
      const response = await this.fetcher(this.base + "/api/v1/preferences", {
        headers: { Authorization: "Bearer " + token },
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok)
        throw new ApiError("http", "로그인을 확인하지 못했습니다.", {
          status: response.status,
        });
      parsePreferences(await response.json());
      if (this.snapshot.revision !== revision || controller.signal.aborted)
        throw abortError();
      // Capability discovery must never replace authentication or infer a demo mode.
      let memberNavigation = false;
      try {
        const capability = await this.fetcher(
          this.base + "/api/v1/preview-status",
          {
            headers: { Authorization: "Bearer " + token },
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          },
        );
        if (capability.status === 401)
          throw new ApiError(
            "http",
            "로그인이 만료됐어요. 다시 로그인해 주세요.",
            { status: 401 },
          );
        if (capability.ok)
          memberNavigation =
            (await capability.json()).member_navigation === true;
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof ApiError && error.status === 401)
        )
          throw error;
        // Older servers may not offer this API. Existing signed-in features remain available.
      }
      // The provider response identifies the account; the backend accepted the
      // token above. Never decode or hash a token to infer a user's identity.
      let scope = "session." + newTripHistoryId();
      if (
        identity &&
        isHistoryId(identity.userId) &&
        globalThis.crypto?.subtle
      ) {
        try {
          const bytes = new TextEncoder().encode(
            JSON.stringify([
              this.base,
              identity.provider,
              identity.userId.toLowerCase(),
            ]),
          );
          const digest = await crypto.subtle.digest("SHA-256", bytes);
          scope =
            "account." +
            Array.from(new Uint8Array(digest), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join("");
        } catch {
          /* A local storage identity is optional for login. */
        }
      }
      if (this.snapshot.revision !== revision || controller.signal.aborted)
        throw abortError();
      this.token = token;
      this.historyScope = scope;
      this.memberNavigation = memberNavigation;
      this.change("ready");
    } catch (error) {
      if (this.snapshot.revision === revision) this.signOut();
      throw error;
    } finally {
      this.requests.delete(controller);
    }
  }
  private requestAuthenticatedJson = async (
    path: string,
    options: {
      method?: "GET" | "POST" | "PUT";
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<unknown> =>
    this.scoped(async () => {
      const response = await this.authorizedFetch(this.base + path, {
        method: options.method ?? "GET",
        signal: options.signal,
        ...(options.body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(options.body),
            }),
      });
      if (!response.ok)
        throw new ApiError("http", "회원 서버 요청을 완료하지 못했어요.", {
          status: response.status,
        });
      try {
        return await response.json();
      } catch {
        throw new ApiError(
          "contract",
          "회원 서버 응답 형식을 확인하지 못했어요.",
        );
      }
    });
  private authorizedFetch: typeof fetch = async (input, init = {}) => {
    if (!this.token || this.snapshot.status !== "ready")
      throw new ApiError("http", "로그인이 필요합니다.", { status: 401 });
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url,
    );
    if (
      url.origin !== new URL(this.base).origin ||
      !url.pathname.startsWith(
        new URL(this.base).pathname.replace(/\/$/, "") + "/api/",
      )
    )
      throw new Error("인증 토큰은 지정한 API 서버에만 전달합니다.");
    const revision = this.snapshot.revision;
    const controller = new AbortController();
    this.requests.add(controller);
    const cancel = () => controller.abort();
    init.signal?.addEventListener("abort", cancel, { once: true });
    if (init.signal?.aborted) controller.abort();
    try {
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer " + this.token);
      const response = await this.fetcher(input, {
        ...init,
        headers,
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
      });
      // Buffer before returning so a slow response body cannot cross accounts.
      const body = await response.arrayBuffer();
      if (revision !== this.snapshot.revision || controller.signal.aborted)
        throw abortError();
      if (response.status === 401) this.signOut();
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } finally {
      init.signal?.removeEventListener("abort", cancel);
      this.requests.delete(controller);
    }
  };
}

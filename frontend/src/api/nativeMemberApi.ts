import { nativeRequest } from "../lib/native";
import { abortError } from "./errors";
import { parseAvatarChoice } from "./avatar";
import type { DriveUpApi } from "./types";
import { createNativeApi } from "./nativeDriveUpApi";
import { parseOnboardingState, parsePreferences, parseRoadAddress } from "./http/contract";
import { createMemberNavigationClient } from "../navigation/memberNavigation";

/** Native owns credentials and all LIVE fixes. Only read/history and orphan abort enter JS. */
export function createNativeMemberApi(
  current: () => boolean,
  scope: string | null,
): DriveUpApi {
  async function request(
    action: string,
    payload: unknown = {},
    signal?: AbortSignal,
  ) {
    if (!current() || signal?.aborted) throw abortError();
    const value = await nativeRequest(action, payload, signal);
    if (!current() || signal?.aborted) throw abortError();
    return value;
  }
  const navigation = createMemberNavigationClient(async (path, options) => {
    const url = new URL(path, "https://native.invalid");
    const suffix = url.pathname.replace(/^\/api\/v1\/navigation\/sessions/, "");
    if (options.method !== "POST") {
      if (!suffix)
        return request(
          "member.history",
          {
            limit: Number(url.searchParams.get("limit") ?? 20),
            ...(url.searchParams.has("before")
              ? { before: Number(url.searchParams.get("before")) }
              : {}),
          },
          options.signal,
        );
      if (suffix === "/active")
        return request("member.active", {}, options.signal);
      if (/^\/[a-zA-Z0-9-]{1,80}$/.test(suffix))
        return request(
          "member.get",
          { id: decodeURIComponent(suffix.slice(1)) },
          options.signal,
        );
    }
    const body = options.body as
      { outcome?: unknown; route_version?: unknown } | undefined;
    if (
      /^\/[a-zA-Z0-9-]{1,80}\/finish$/.test(suffix) &&
      options.method === "POST" &&
      body?.outcome === "ABORTED"
    ) {
      return request(
        "member.finish",
        {
          id: suffix.split("/")[1],
          route_version: body.route_version,
          outcome: "ABORTED",
        },
        options.signal,
      );
    }
    throw new Error("실제 위치 안내는 Android 안내 화면에서 시작해 주세요.");
  });
  const base = createNativeApi();
  const guarded = <T>(operation: () => Promise<T>) => {
    if (!current()) return Promise.reject(abortError());
    return operation().then((value) => {
      if (!current()) throw abortError();
      return value;
    });
  };
  return {
    source: { kind: "native", accountScoped: true },
    navigation,
    getLocalHistoryScope: () => (current() ? scope : null),
    searchPlaces: (q, o) => guarded(() => base.searchPlaces(q, o)),
    getCurrentAddress: async (input, { signal } = {}) => {
      if (!("owner" in input)) throw new Error("주행 중인 경로를 확인하지 못했어요.");
      return parseRoadAddress(await request("navigation.currentAddress", {
        owner: input.owner, route_version: input.route_version,
      }, signal));
    },
    getPreferences: (o) => guarded(() => base.getPreferences(o)),
    savePreferences: async (value, { signal } = {}) =>
      parsePreferences(await request("preferences.write", value, signal)),
    getOnboarding: async ({ signal } = {}) =>
      parseOnboardingState(await request("onboarding.read", {}, signal)),
    getAvatar: async ({ signal } = {}) =>
      parseAvatarChoice(await request("avatar.read", {}, signal)),
    chooseAvatar: async (kind, { signal } = {}) =>
      parseAvatarChoice(
        await request("avatar.write", { avatar_kind: kind }, signal),
      ),
    finishOnboarding: async (value, { signal } = {}) =>
      parseOnboardingState(
        await request(
          "onboarding.write",
          value.action === "complete"
            ? {
                action: value.action,
                preferences: parsePreferences(value.preferences),
              }
            : value,
          signal,
        ),
      ),
    analyzeRoutes: (body, o) => guarded(() => base.analyzeRoutes(body, o)),
    getGrowth: (o) => guarded(() => base.getGrowth!(o)),
  };
}

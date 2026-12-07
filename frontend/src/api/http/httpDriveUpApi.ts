// 기존 DriveUp 서버(/api/v1)용 구현. 연결 구조만 준비돼 있으며 실제 서버와의 연동은 검증되지 않았다.
// - 서버 주소는 환경변수(VITE_DRIVEUP_API_BASE_URL)로만 받는다.
// - 인증 방식은 미확정이다. 비밀키를 브라우저 코드·환경변수에 넣지 않는다.
//   로그인 등으로 런타임에 얻은 사용자 토큰이 있다면 getAuthHeaders 로 주입한다.
// - 요청이 실패하면 ApiError 를 던진다. 예시 결과로 대체하지 않는다.
import { ApiError, isAbortError } from "../errors";
import { parseGrowth } from "../growth";
import { publicRouteText } from "../../lib/publicRouteText";
import type { DriveUpApi, RequestOptions } from "../types";
import {
  parsePlaceList,
  parsePreferences,
  parseRouteAnalysis,
} from "./contract";

export type HttpApiOptions = {
  baseUrl: string;
  /** 런타임에 얻은 사용자 인증 헤더(예: Authorization). 인증 방식 협의 전까지 비워 둔다. */
  getAuthHeaders?: () =>
    Promise<Record<string, string>> | Record<string, string>;
  fetchImpl?: typeof fetch;
};

export function createHttpDriveUpApi({
  baseUrl,
  getAuthHeaders,
  fetchImpl,
}: HttpApiOptions): DriveUpApi {
  const root = baseUrl.replace(/\/+$/, "");
  const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request(
    path: string,
    init: RequestInit & RequestOptions,
  ): Promise<unknown> {
    const auth = (await getAuthHeaders?.()) ?? {};
    let res: Response;
    try {
      res = await doFetch(`${root}${path}`, {
        ...init,
        headers: { Accept: "application/json", ...init.headers, ...auth },
      });
    } catch (e) {
      if (isAbortError(e)) throw e;
      throw new ApiError("network", "서버에 연결하지 못했어요.", { cause: e });
    }
    // 오류 응답 본문 형식은 미확정(전체 명세 대조 필요) — 상태 코드만 사용한다.
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const replayMessage =
        typeof body?.detail === "string" && body.detail.startsWith("REPLAY ")
          ? publicRouteText(body.detail)
          : null;
      throw new ApiError(
        "http",
        replayMessage ?? `서버 오류 (HTTP ${res.status})`,
        {
          status: res.status,
        },
      );
    }
    try {
      return await res.json();
    } catch (e) {
      if (isAbortError(e)) throw e;
      throw new ApiError(
        "contract",
        "서버 응답이 JSON 형식이 아니에요. (전체 명세 대조 필요)",
        { cause: e },
      );
    }
  }

  return {
    source: { kind: "http", baseUrl: root },
    async getGrowth({ signal } = {}) {
      return parseGrowth(
        await request("/api/v1/growth", {
          method: "GET",
          signal,
          cache: "no-store",
        }),
      );
    },

    async searchPlaces(query, { signal } = {}) {
      const q = query.trim();
      if (!q) return [];
      return parsePlaceList(
        await request(`/api/v1/places?q=${encodeURIComponent(q)}`, {
          method: "GET",
          signal,
        }),
      );
    },

    async getPreferences({ signal } = {}) {
      return parsePreferences(
        await request("/api/v1/preferences", { method: "GET", signal }),
      );
    },

    async analyzeRoutes(body, { signal } = {}) {
      const raw = await request("/api/v1/routes/analyze", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return parseRouteAnalysis(raw);
    },
  };
}

/** 서버 모드인데 접근 정보가 없을 때. 모든 요청이 실패하며 예시 결과로 대체하지 않는다. */
export function createUnconfiguredDriveUpApi(reason: string): DriveUpApi {
  const reject = async (): Promise<never> => {
    throw new ApiError("not_configured", reason);
  };
  return {
    source: { kind: "unconfigured", reason },
    searchPlaces: reject,
    getPreferences: reject,
    analyzeRoutes: reject,
  };
}

// 예시 API 구현. 실제 서버 대신 지연 후 예시 응답을 돌려준다.
// 서버와 같은 입력(위도·경도, 성향)과 같은 출력 모양(RouteAnalysis)을 사용한다.
// 실제 후보 선정은 서버가 수행한다.
import type {
  LatLng,
  Place,
  RouteAnalysis,
  RouteAnalyzeRequest,
  RouteCandidate,
} from "../../types/driveUp";
import { abortError, ApiError } from "../errors";
import type { DriveUpApi, RequestOptions } from "../types";
import {
  demoQueries,
  mockPlaces,
  mockPreferences,
  mockScenarioByPlace,
} from "./mockData";

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const normalize = (s: string) => s.replace(/\s/g, "").toLowerCase();

function distanceKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) *
      Math.cos(rad(b.latitude)) *
      Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

const findPlaceAt = (p: LatLng) =>
  mockPlaces.find(
    (m) => m.latitude === p.latitude && m.longitude === p.longitude,
  );

export type MockApiOptions = {
  /** 검색 지연(ms). 기본값은 짧은 검색어일수록 늦게 응답해 '이전 응답 무시'를 확인하기 쉽게 한다. */
  searchDelay?: (query: string) => number;
  analyzeDelay?: number;
};

export function createMockDriveUpApi(options: MockApiOptions = {}): DriveUpApi {
  const searchDelay =
    options.searchDelay ??
    ((q: string) => Math.max(300, 1100 - q.length * 200));
  const analyzeDelay = options.analyzeDelay ?? 1000;
  const failedOnce = new Set<string>();

  return {
    source: {
      kind: "mock",
      demo: {
        suggestions: [
          "서울시청",
          "강남역",
          "잠실",
          "외딴 산장",
          "섬마을",
          "비교 실패",
          "추천 없음",
        ],
        noResultQuery: demoQueries.noResult,
        failureQuery: demoQueries.failure,
      },
    },

    async searchPlaces(
      query: string,
      { signal }: RequestOptions = {},
    ): Promise<Place[]> {
      const q = normalize(query);
      await delay(searchDelay(q), signal);
      if (q.includes(normalize(demoQueries.failure)))
        throw new ApiError("network", "예시 연결 실패");
      if (!q) return [];
      // 일치하는 장소만 반환한다. 결과가 없으면 빈 배열 (전체 목록으로 대체하지 않음)
      return mockPlaces.filter((p) =>
        normalize(p.name + p.address).includes(q),
      );
    },

    async getPreferences({ signal }: RequestOptions = {}) {
      await delay(400, signal);
      return { ...mockPreferences };
    },

    async analyzeRoutes(
      request: RouteAnalyzeRequest,
      { signal }: RequestOptions = {},
    ): Promise<RouteAnalysis> {
      await delay(analyzeDelay, signal);
      const ids = [
        findPlaceAt(request.origin)?.id,
        findPlaceAt(request.destination)?.id,
      ];
      const scenario = ids
        .map((id) => (id ? mockScenarioByPlace[id] : undefined))
        .find(Boolean);
      const searchId = `mock-${Date.now().toString(36)}`;

      if (scenario === "fail_once") {
        const key = ids.join(">");
        if (!failedOnce.has(key)) {
          failedOnce.add(key);
          throw new ApiError(
            "network",
            "예시 경로 비교 실패 (재시도하면 성공해요)",
          );
        }
      }
      if (scenario === "no_route") {
        return {
          mode: "mock",
          status: "no_route",
          search_id: searchId,
          fastest_route_id: null,
          recommended_route_id: null,
          routes: [],
          reason: null,
          warnings: [],
        };
      }

      // 직선거리 기반의 그럴듯한 예시 값 (초·미터 단위)
      const roadM = Math.round(
        distanceKm(request.origin, request.destination) * 1300,
      );
      const fastSec = Math.round((roadM / 1000 / 28) * 3600 + 300);
      const fastest: RouteCandidate = {
        id: "r1",
        label: "1차 후보",
        within_time_budget: true,
        duration_sec: fastSec,
        distance_m: roadM,
        left_turn_count: 5,
        uturn_count: 1,
        congestion: "보통",
        geometry: null,
      };

      if (scenario === "single") {
        return {
          mode: "mock",
          status: "ok",
          search_id: searchId,
          fastest_route_id: "r1",
          recommended_route_id: null,
          routes: [fastest],
          reason:
            "비교할 다른 후보가 없어 찾은 경로를 기준으로 보여드려요. (예시 응답)",
          warnings: [],
        };
      }
      if (scenario === "single_no_info") {
        const route = { ...fastest, uturn_count: null, congestion: null };
        return {
          mode: "mock",
          status: "ok",
          search_id: searchId,
          fastest_route_id: "r1",
          recommended_route_id: null,
          routes: [route],
          reason: null,
          warnings: [
            "혼잡·유턴 정보를 확인할 수 없어요. (예시 응답)",
          ],
        };
      }

      const altSeconds = Math.round(fastSec * 1.15);
      const improves = scenario !== "no_recommendation";
      const alt: RouteCandidate = {
        id: "r2",
        label: "2차 후보",
        duration_sec: altSeconds,
        distance_m: Math.round(roadM * 1.11),
        left_turn_count: improves ? 2 : 5,
        uturn_count: improves ? 0 : 1,
        congestion: null,
        geometry: null,
      };
      const prefs = request.preferences;
      const allowance = prefs.max_extra_minutes_per_100km == null
        ? prefs.max_extra_minutes * 60
        : Math.floor(prefs.max_extra_minutes_per_100km * 60 * roadM / 100_000);
      const allowed = Math.min(allowance, Math.floor(fastSec * .2));
      const leftWeight = prefs.left_turn;
      const turnWeight = prefs.uturn;
      const totalWeight = leftWeight + turnWeight;
      // These example routes have comparable left-turn and U-turn counts only.
      const routes = [fastest, alt].map((route) => ({
        ...route,
        burden_score: totalWeight
          ? Number((100 * (leftWeight * (route.left_turn_count ?? 0) / 5 +
              turnWeight * (route.uturn_count ?? 0)) / totalWeight).toFixed(2))
          : prefs.congestion || prefs.right_turn || prefs.complex_maneuver ? null : 0,
        within_time_budget: (route.duration_sec ?? Infinity) <= fastSec + allowed,
      })).sort((a, b) => (a.burden_score ?? Infinity) - (b.burden_score ?? Infinity));
      return {
        mode: "mock",
        status: "ok",
        search_id: searchId,
        fastest_route_id: fastest.id,
        recommended_route_id: null,
        score_version: "driveup-preference-v1",
        routes,
        allowed_extra_sec: allowed,
        reason: null,
        warnings: [],
      };
    },
  };
}

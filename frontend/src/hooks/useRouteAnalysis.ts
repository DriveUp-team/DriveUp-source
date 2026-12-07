import { useCallback, useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { ApiError, isAbortError, toApiError } from "../api/errors";
import { LatestRequest } from "../lib/latestRequest";
import type {
  Place,
  Preferences,
  RouteAnalysis,
  RouteAnalyzeRequest,
} from "../types/driveUp";

/**
 * 비교 결과는 요청 조건(출발지·목적지·성향)에서 만든 key 와 함께 저장한다.
 * 화면은 현재 조건의 key 와 같은 결과만 표시하므로, 조건이 바뀐 뒤 도착한 이전 결과가 섞이지 않는다.
 */
export type RouteAnalysisState =
  | { status: "idle" }
  | { status: "loading"; key: string; retryDestination?: string }
  | { status: "success"; key: string; data: RouteAnalysis }
  | { status: "error"; key: string; error: ApiError };

export function analysisKey(
  origin: Place | null,
  dest: Place | null,
  prefs: Preferences | null,
): string | null {
  if (!origin || !dest || !prefs) return null;
  return [
    origin.id,
    origin.latitude,
    origin.longitude,
    dest.id,
    dest.latitude,
    dest.longitude,
    prefs.left_turn,
    prefs.uturn,
    prefs.congestion,
    prefs.right_turn ?? "",
    prefs.complex_maneuver ?? "",
    prefs.max_extra_minutes,
    prefs.max_extra_minutes_per_100km ?? "",
  ].join("|");
}

export function useRouteAnalysis() {
  const api = useDriveUpApi();
  const [state, setState] = useState<RouteAnalysisState>({ status: "idle" });
  const latest = useRef(new LatestRequest());

  useEffect(() => {
    if (state.status !== "success") return;
    const deadlines = state.data.routes.flatMap(route =>
      route.incidents?.validUntilMs == null ? [] : [route.incidents.validUntilMs],
    );
    if (!deadlines.length) return;
    const next = Math.min(...deadlines);
    const expire = () => {
      const now = Date.now();
      if (now < next) return;
      setState(current => {
        if (current !== state) return current;
        const routes = state.data.routes.map(route =>
          route.incidents?.validUntilMs != null && route.incidents.validUntilMs <= now
            ? { ...route, incidents: { status: "unavailable" as const, items: [] } }
            : route,
        );
        return { ...state, data: { ...state.data, routes } };
      });
    };
    const timer = window.setTimeout(expire, Math.max(0, next - Date.now()) + 1);
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [state]);

  useEffect(() => {
    const req = latest.current;
    return () => req.cancel();
  }, []);

  /** 진행 중 요청 취소 + 결과 초기화 (장소·성향 변경, 화면 이탈 시) */
  const reset = useCallback(() => {
    latest.current.cancel();
    setState({ status: "idle" });
  }, []);

  const run = useCallback(
    async (
      key: string,
      request: RouteAnalyzeRequest,
      retryDestination?: string,
    ) => {
      if (latest.current.pending) return; // 중복 요청 방지
      const req = latest.current.start();
      setState({ status: "loading", key, retryDestination });
      try {
        const data = await api.analyzeRoutes(request, { signal: req.signal });
        if (!import.meta.env.DEV && data.mode !== "REAL")
          throw new ApiError(
            "http",
            "실시간 경로를 불러올 수 없어요. 잠시 후 다시 시도해 주세요.",
          );
        if (req.isCurrent()) setState({ status: "success", key, data });
      } catch (e) {
        if (!req.isCurrent() || isAbortError(e)) return;
        setState({ status: "error", key, error: toApiError(e) });
      } finally {
        // 성공·실패와 관계없이 이 요청의 진행 상태를 끝낸다. (취소된 경우 reset/새 요청이 상태를 이미 바꿈)
        req.finish();
      }
    },
    [api],
  );

  return { state, run, reset };
}

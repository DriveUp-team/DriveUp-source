import { useCallback, useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { isAbortError, toApiError, type ApiError } from "../api/errors";
import { LatestRequest } from "../lib/latestRequest";
import type { Place } from "../types/driveUp";

/** 결과는 항상 그 결과를 만든 검색어(query)와 함께 저장해 검색어와 결과가 어긋나지 않게 한다. */
export type PlaceSearchState =
  | { status: "idle" }
  | { status: "loading"; query: string }
  | { status: "success"; query: string; results: Place[] }
  | { status: "error"; query: string; error: ApiError };

export function usePlaceSearch() {
  const api = useDriveUpApi();
  const [state, setState] = useState<PlaceSearchState>({ status: "idle" });
  const latest = useRef(new LatestRequest());

  useEffect(() => {
    const req = latest.current;
    return () => req.cancel();
  }, []);

  /** 진행 중 요청을 취소하고 결과를 비운다 (검색어 지우기·수정 시) */
  const reset = useCallback(() => {
    latest.current.cancel();
    setState({ status: "idle" });
  }, []);

  const search = useCallback(
    async (raw: string) => {
      const query = raw.trim();
      if (!query) return reset();
      const req = latest.current.start(); // 이전 검색은 취소 — 가장 최신 요청만 반영
      setState({ status: "loading", query });
      try {
        const results = await api.searchPlaces(query, { signal: req.signal });
        if (req.isCurrent()) setState({ status: "success", query, results });
      } catch (e) {
        // 취소·대체된 요청은 연결 오류로 표시하지 않는다
        if (!req.isCurrent() || isAbortError(e)) return;
        setState({ status: "error", query, error: toApiError(e) });
      } finally {
        req.finish();
      }
    },
    [api, reset],
  );

  return { state, search, reset };
}

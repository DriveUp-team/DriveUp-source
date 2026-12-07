import { useCallback, useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { ApiError, isAbortError } from "../api/errors";
import type { GrowthSnapshot } from "../api/growth";
import type { DriveUpApi } from "../api/types";
import { LatestRequest } from "../lib/latestRequest";

type GrowthRead = {
  owner: DriveUpApi;
  data: GrowthSnapshot | null;
  error: string;
  unavailable?: boolean;
};

const unavailableMessage =
  "현재 서버에서 회원 성장 기록을 제공하지 않아요. 성장 기능이 연결되면 내 경험치와 업적을 볼 수 있어요.";

/** Reads one server snapshot. A replaced account/request cannot keep its old values on screen. */
export function useGrowthSnapshot() {
  const api = useDriveUpApi();
  const latest = useRef(new LatestRequest());
  const [read, setRead] = useState<GrowthRead | null>(null);
  const load = useCallback(async () => {
    if (api.source.kind === "mock") return;
    const request = latest.current.start();
    setRead(null);
    try {
      if (!api.getGrowth) {
        if (request.isCurrent())
          setRead({
            owner: api,
            data: null,
            error: unavailableMessage,
            unavailable: true,
          });
        return;
      }
      const data = await api.getGrowth({ signal: request.signal });
      if (request.isCurrent()) setRead({ owner: api, data, error: "" });
    } catch (error) {
      if (request.isCurrent()) {
        const status = error instanceof ApiError ? error.status : undefined;
        const unavailable = status === 404 || status === 501;
        setRead({
          owner: api,
          data: null,
          error: isAbortError(error)
            ? "조회가 취소됐어요. 성장 기록을 다시 불러와 주세요."
            : unavailable
              ? unavailableMessage
              : status === 401
                ? "로그인이 만료됐어요. 다시 로그인해 주세요."
                : "서버 연결을 확인한 뒤 성장 기록을 다시 불러와 주세요.",
          unavailable,
        });
      }
    } finally {
      request.finish();
    }
  }, [api]);
  useEffect(() => {
    void load();
    window.addEventListener("driveup-native-resume", load);
    const current = latest.current;
    return () => {
      current.cancel();
      window.removeEventListener("driveup-native-resume", load);
    };
  }, [load]);
  const current = read?.owner === api ? read : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? "",
    unavailable: current?.unavailable ?? false,
    busy: api.source.kind !== "mock" && current === null,
    load,
  };
}

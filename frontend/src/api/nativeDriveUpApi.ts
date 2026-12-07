import type { DriveUpApi } from "./types";
import { nativeRequest } from "../lib/native";
import { ApiError } from "./errors";
import { parseCompletedUse, parseGrowth } from "./growth";
import {
  parsePlaceList,
  parsePreferences,
  parseRouteAnalysis,
} from "./http/contract";
export function createNativeApi(): DriveUpApi {
  const requireReplay = async (signal?: AbortSignal) => {
    if (import.meta.env.VITE_DRIVEUP_REPLAY !== "true") return;
    const status = await nativeRequest("replay.status", {}, signal);
    if (
      !status ||
      typeof status !== "object" ||
      !("mode" in status) ||
      status.mode !== "REPLAY"
    )
      throw new ApiError(
        "not_configured",
        "REPLAY 전용 Android 빌드를 확인해 주세요.",
      );
  };
  return {
    source: { kind: "native" },
    reportCompletedUse: async (input, { signal } = {}) =>
      parseCompletedUse(
        await nativeRequest("growth.selfReport", input, signal),
      ),
    getGrowth: async ({ signal } = {}) =>
      parseGrowth(await nativeRequest("growth.read", {}, signal)),
    searchPlaces: async (q, { signal } = {}) => {
      await requireReplay(signal);
      return parsePlaceList(
        await nativeRequest("places", { q: q.trim() }, signal),
      );
    },
    getPreferences: async ({ signal } = {}) => {
      await requireReplay(signal);
      return parsePreferences(await nativeRequest("preferences", {}, signal));
    },
    analyzeRoutes: async (body, { signal } = {}) => {
      await requireReplay(signal);
      return parseRouteAnalysis(await nativeRequest("analyze", body, signal));
    },
  };
}

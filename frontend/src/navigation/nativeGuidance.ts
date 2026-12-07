import { nativeRequest } from "../lib/native";
import type { LatLng } from "../types/driveUp";
import { MAX_ROUTE_POINTS, validPoint } from "../map/geometry";

export type GuidanceIdentity = {
  token: string;
  search_id: string;
  route_id: string;
  route_version: number;
};
export type GuidanceSnapshot = GuidanceIdentity & {
  sequence: number;
  location_source: "NONE" | "LIVE" | "REPLAY";
  state: "READY" | "RUNNING" | "UNCERTAIN" | "PAUSED" | "ENDED";
  detail: string;
  progress: number | null;
  remaining_geometry_m: number | null;
  eta_sec: null;
  position: (LatLng & { heading: number | null; moving: boolean }) | null;
  next_guide: {
    id: string;
    text: string;
    distance_m: number;
    type: number;
  } | null;
  voice: { ready: boolean; muted: boolean; status: string };
};
export type LoadedGuidance = GuidanceSnapshot & {
  geometry: LatLng[];
  distance_m: number;
  duration_sec: number;
  live_available: boolean;
};
const text = (s: unknown): s is string =>
  typeof s === "string" && s.trim().length > 0 && s.length <= 1000;
const number = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;
const nullable = (n: unknown) => n === null || number(n);

export function parseGuidance(
  value: unknown,
  identity?: GuidanceIdentity,
): GuidanceSnapshot {
  const v = value as GuidanceSnapshot | null;
  if (
    !v ||
    !text(v.token) ||
    !text(v.search_id) ||
    !text(v.route_id) ||
    !Number.isSafeInteger(v.route_version) ||
    v.route_version < 1 ||
    !Number.isSafeInteger(v.sequence) ||
    v.sequence < 1 ||
    !["NONE", "LIVE", "REPLAY"].includes(v.location_source) ||
    !["READY", "RUNNING", "UNCERTAIN", "PAUSED", "ENDED"].includes(v.state) ||
    !text(v.detail) ||
    !nullable(v.progress) ||
    (v.progress !== null && v.progress > 1) ||
    !nullable(v.remaining_geometry_m) ||
    v.eta_sec !== null ||
    !v.voice ||
    typeof v.voice.ready !== "boolean" ||
    typeof v.voice.muted !== "boolean" ||
    !text(v.voice.status)
  ) {
    throw new Error(
      "안내 상태를 확인하지 못했어요. 경로를 다시 선택해 주세요.",
    );
  }
  if (
    identity &&
    (v.token !== identity.token ||
      v.search_id !== identity.search_id ||
      v.route_id !== identity.route_id ||
      v.route_version !== identity.route_version)
  )
    throw new Error("선택한 경로와 안내 정보가 달라 표시를 중지했어요.");
  if (
    v.position !== null &&
    (!v.position ||
      !validPoint(v.position) ||
      !nullable(v.position.heading) ||
      (v.position.heading !== null && v.position.heading > 360) ||
      typeof v.position.moving !== "boolean")
  )
    throw new Error("위치 정보를 확인하지 못했어요.");
  if (
    v.next_guide !== null &&
    (!v.next_guide ||
      !text(v.next_guide.id) ||
      !text(v.next_guide.text) ||
      !number(v.next_guide.distance_m) ||
      !Number.isSafeInteger(v.next_guide.type))
  )
    throw new Error("다음 안내를 확인하지 못했어요.");
  if (v.state !== "RUNNING" && (v.position !== null || v.next_guide !== null))
    throw new Error("중지되거나 불확실한 위치의 안내를 차단했어요.");
  if (
    v.state === "RUNNING" &&
    (v.location_source === "NONE" || v.position === null || v.progress === null)
  )
    throw new Error("현재 위치가 없는 안내를 차단했어요.");
  return v;
}

export async function loadNativeGuidance(
  searchId: string,
  routeId: string,
  signal: AbortSignal,
): Promise<LoadedGuidance | null> {
  if (signal.aborted) return null;
  const prepared = (await nativeRequest(
    "replay.guidance.prepare",
    { search_id: searchId, route_id: routeId, route_version: 1 },
    signal,
  )) as { ticket?: unknown } | null;
  if (signal.aborted) return null;
  if (!prepared || !text(prepared.ticket))
    throw new Error("선택 경로 안내를 준비하지 못했어요.");
  // Once native open starts, keep its reply so a late-created token can be
  // closed after navigation/cancellation. Aborting only the JS listener would
  // discard that token without releasing the native preview.
  const raw = await nativeRequest("guidance.preview.open", {
    ticket: prepared.ticket,
  });
  const initial = raw as LoadedGuidance;
  if (signal.aborted) {
    if (text(initial?.token))
      void nativeRequest("guidance.preview.close", {
        token: initial.token,
      }).catch(() => {});
    return null;
  }
  try {
    parseGuidance(initial);
    if (
      initial.search_id !== searchId ||
      initial.route_id !== routeId ||
      initial.route_version !== 1 ||
      !Array.isArray(initial.geometry) ||
      initial.geometry.length < 2 ||
      initial.geometry.length > MAX_ROUTE_POINTS ||
      !initial.geometry.every(validPoint) ||
      !number(initial.distance_m) ||
      !number(initial.duration_sec) ||
      typeof initial.live_available !== "boolean"
    )
      throw new Error("선택한 경로의 지도·안내 정보가 일치하지 않아요.");
    return initial;
  } catch (error) {
    if (text(initial?.token))
      void nativeRequest("guidance.preview.close", {
        token: initial.token,
      }).catch(() => {});
    throw error;
  }
}

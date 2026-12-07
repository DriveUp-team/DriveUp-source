import { nativeRequest } from "../lib/native";
import { MAX_ROUTE_POINTS, validPoint } from "../map/geometry";
import { parseTrafficSegments } from "../map/traffic";
import type { LatLng, TrafficSegment } from "../types/driveUp";

export type GuidanceIdentity = {
  owner: string;
  search_id: string;
  route_id: string;
  route_version: number;
};
export type NativeGuidanceState = GuidanceIdentity & {
  revision: number;
  source: "NONE" | "LIVE" | "REPLAY";
  state:
    | "READY"
    | "STARTING"
    | "RUNNING"
    | "LOCATION_UNCERTAIN"
    | "STOPPED"
    | "FAILED"
    | "PERMISSION_REQUIRED"
    | "REROUTE_REQUIRED"
    | "REROUTE_LOCATING"
    | "ARRIVAL_ESTIMATED"
    | "REPLAY_FINISHED";
  completion_kind: "ARRIVAL_ESTIMATE" | "REPLAY" | "ABORTED" | null;
  cleanup_pending: boolean;
  background_supported: boolean;
  background_active: boolean;
  background_rerouting: boolean;
  reroute_retry_after_ms: number | null;
  detail: string;
  match: string;
  precise_permission: boolean;
  gps_enabled: boolean | null;
  location_settings_supported: boolean;
  location_issue:
    | "NONE"
    | "PERMISSION_REQUIRED"
    | "GPS_DISABLED"
    | "POSITION_UNCERTAIN"
    | "START_MISMATCH"
    | "POSITION_EXPIRED"
    | "SOURCE_UNAVAILABLE"
    | "RESOURCES_PENDING";
  location_recovery:
    "NONE" | "WAIT" | "RESTART" | "APP_SETTINGS" | "DEVICE_SETTINGS";
  map_ready: boolean;
  next: { id: string; text: string; type?: number; distance_m: number; destination_distance_m?: number } | null;
  remaining_geometry_m: number | null;
  remaining_saved_sec: number | null;
  current_road: string | null;
  current_position_label: string | null;
  speed_limit_kmh: number | null;
  overspeed: boolean;
  current_speed_kmh: number | null;
  speed_valid_until_ms: number | null;
  voice: { ready: boolean; muted: boolean; status: string };
  voice_events: number;
};
export type PreparedGuidance = GuidanceIdentity & {
  geometry: LatLng[];
  destination?: LatLng;
  traffic_segments?: TrafficSegment[];
  distance_m: number;
  duration_sec: number;
  received_at: string | null;
};
export type PendingGuidance = { id: string; route_version: number };
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const text = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length <= max;

export async function checkPendingGuidance(
  signal: AbortSignal,
  loginRevision?: number,
): Promise<PendingGuidance | null> {
  const value =
    loginRevision === undefined
      ? await nativeRequest("navigation.recovery.check", {}, signal)
      : await nativeRequest(
          "auth.recovery.check",
          { login_revision: loginRevision },
          signal,
        );
  if (record(value)) {
    const attempt = value.attempt;
    if (attempt === null) return null;
    if (
      record(attempt) &&
      typeof attempt.id === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(attempt.id) &&
      typeof attempt.route_version === "number" &&
      Number.isSafeInteger(attempt.route_version) &&
      attempt.route_version > 0
    ) {
      return { id: attempt.id, route_version: attempt.route_version };
    }
  }
  throw Error("이전 안내 상태를 확인하지 못했어요. 다시 시도해 주세요.");
}

export async function stopPendingGuidance(
  attempt: PendingGuidance,
  signal: AbortSignal,
  loginRevision?: number,
) {
  const value =
    loginRevision === undefined
      ? await nativeRequest("navigation.recovery.stop", attempt, signal)
      : await nativeRequest(
          "auth.recovery.stop",
          { ...attempt, login_revision: loginRevision },
          signal,
        );
  if (!record(value) || value.closed !== true)
    throw Error("이전 안내 종료를 확인하지 못했어요. 다시 시도해 주세요.");
}
const integer = (v: unknown): v is number =>
  finite(v) && Number.isSafeInteger(v);
function matches(v: Record<string, unknown>, identity: GuidanceIdentity) {
  return (
    v.owner === identity.owner &&
    v.search_id === identity.search_id &&
    v.route_id === identity.route_id &&
    v.route_version === identity.route_version
  );
}
export function parseGuidanceState(
  value: unknown,
  identity: GuidanceIdentity,
  revision = 0,
): NativeGuidanceState | null {
  if (
    !record(value) ||
    !matches(value, identity) ||
    !integer(value.revision) ||
    !["NONE", "LIVE", "REPLAY"].includes(String(value.source)) ||
    ![
      "READY",
      "STARTING",
      "RUNNING",
      "LOCATION_UNCERTAIN",
      "STOPPED",
      "FAILED",
      "PERMISSION_REQUIRED",
      "REROUTE_REQUIRED",
      "REROUTE_LOCATING",
      "ARRIVAL_ESTIMATED",
      "REPLAY_FINISHED",
    ].includes(String(value.state)) ||
    !text(value.detail, 1000) ||
    !text(value.match, 80) ||
    typeof value.precise_permission !== "boolean" ||
    typeof value.map_ready !== "boolean" ||
    !(
      value.remaining_geometry_m === null || finite(value.remaining_geometry_m)
    ) ||
    !integer(value.voice_events) ||
    !record(value.voice) ||
    typeof value.voice.ready !== "boolean" ||
    typeof value.voice.muted !== "boolean" ||
    !text(value.voice.status, 1000)
  )
    throw Error("안내 상태의 경로·버전을 확인하지 못했어요.");
  const backgroundSupported = value.background_supported ?? false;
  const backgroundActive = value.background_active ?? false;
  const backgroundRerouting = value.background_rerouting ?? false;
  if (
    typeof backgroundRerouting !== "boolean" ||
    (backgroundRerouting &&
      (!backgroundSupported ||
        backgroundActive ||
        value.source !== "LIVE" ||
        !["REROUTE_REQUIRED", "REROUTE_LOCATING"].includes(
          String(value.state),
        )))
  )
    throw Error("백그라운드 재탐색 상태를 확인하지 못했어요.");
  if (
    typeof backgroundSupported !== "boolean" ||
    typeof backgroundActive !== "boolean" ||
    (backgroundActive &&
      (!backgroundSupported ||
        value.source !== "LIVE" ||
        !["STARTING", "RUNNING", "LOCATION_UNCERTAIN"].includes(
          String(value.state),
        )))
  )
    throw Error("화면 꺼짐 안내 상태를 확인하지 못했어요.");
  const next = value.next;
  const completion = value.completion_kind ?? null;
  const cleanupPending = value.cleanup_pending ?? false;
  const retryAfter = value.reroute_retry_after_ms ?? null;
  const gpsEnabled = value.gps_enabled ?? null;
  const settingsSupported = value.location_settings_supported ?? false;
  const issue = value.location_issue ?? "NONE";
  const recovery = value.location_recovery ?? "NONE";
  const recoveries: Record<string, string[]> = {
    NONE: ["NONE"],
    PERMISSION_REQUIRED: ["APP_SETTINGS"],
    GPS_DISABLED: ["DEVICE_SETTINGS"],
    POSITION_UNCERTAIN: [
      value.state === "LOCATION_UNCERTAIN" ? "WAIT" : "RESTART",
    ],
    START_MISMATCH: ["RESTART"],
    POSITION_EXPIRED: ["RESTART"],
    SOURCE_UNAVAILABLE: ["RESTART"],
    RESOURCES_PENDING: ["NONE"],
  };
  if (
    !(gpsEnabled === null || typeof gpsEnabled === "boolean") ||
    typeof settingsSupported !== "boolean" ||
    typeof issue !== "string" ||
    typeof recovery !== "string" ||
    !Object.prototype.hasOwnProperty.call(recoveries, issue) ||
    !recoveries[issue].includes(recovery) ||
    (issue !== "NONE" &&
      issue !== "RESOURCES_PENDING" &&
      value.source !== "LIVE") ||
    (issue === "RESOURCES_PENDING" && cleanupPending !== true) ||
    (issue === "PERMISSION_REQUIRED" && value.precise_permission !== false) ||
    (issue === "GPS_DISABLED" && gpsEnabled !== false) ||
    (["RUNNING", "STARTING"].includes(String(value.state)) && issue !== "NONE")
  )
    throw Error("위치 상태와 복구 방법을 확인하지 못했어요.");
  if (
    value.state === "LOCATION_UNCERTAIN" &&
    (value.source !== "LIVE" ||
      value.match !== "UNCERTAIN" ||
      issue !== "POSITION_UNCERTAIN" ||
      recovery !== "WAIT" ||
      gpsEnabled !== true ||
      value.precise_permission !== true ||
      value.next !== null ||
      value.remaining_geometry_m !== null ||
      value.remaining_saved_sec != null ||
      completion !== null ||
      cleanupPending)
  )
    throw Error("위치 재확인 중의 안내 응답을 차단했어요.");
  if (
    value.state === "STARTING" &&
    (value.source !== "LIVE" ||
      value.map_ready !== true ||
      value.match !== "LOCKING" ||
      value.next !== null ||
      value.remaining_geometry_m !== null ||
      value.remaining_saved_sec != null ||
      completion !== null ||
      value.voice_events !== 0)
  )
    throw Error("시작 위치 확인 전의 안내 응답을 차단했어요.");
  if (!(
    retryAfter === null ||
    (integer(retryAfter) &&
      retryAfter <= 10000 &&
      value.source === "LIVE" &&
      ["REROUTE_REQUIRED", "REROUTE_LOCATING"].includes(String(value.state)))
  ))
    throw Error("재탐색 요청 간격을 확인하지 못했어요.");
  if (
    value.state === "REROUTE_LOCATING" &&
    (value.source !== "LIVE" ||
      value.match !== "STOPPED" ||
      value.next !== null ||
      value.remaining_geometry_m !== null ||
      value.remaining_saved_sec != null)
  )
    throw Error("새 위치 확인 중의 안내를 차단했어요.");
  if (
    typeof cleanupPending !== "boolean" ||
    (cleanupPending &&
      (value.state === "RUNNING" ||
        value.next !== null ||
        value.remaining_geometry_m !== null ||
        value.remaining_saved_sec != null ||
        value.match !== "STOPPED"))
  )
    throw Error("자원 정리 상태를 확인하지 못했어요.");
  if (
    (value.state === "ARRIVAL_ESTIMATED" &&
      (completion !== "ARRIVAL_ESTIMATE" || value.source !== "LIVE")) ||
    (value.state === "REPLAY_FINISHED" &&
      (completion !== "REPLAY" || value.source !== "REPLAY")) ||
    (!["ARRIVAL_ESTIMATED", "REPLAY_FINISHED"].includes(String(value.state)) &&
      completion !== null &&
      !(value.state === "STOPPED" && completion === "ABORTED")) ||
    (["ARRIVAL_ESTIMATED", "REPLAY_FINISHED"].includes(String(value.state)) &&
      (value.match !== "STOPPED" || value.remaining_geometry_m !== null))
  )
    throw Error("안내 종료 종류를 확인하지 못했어요.");
  const remainingTime = value.remaining_saved_sec ?? null;
  if (
    !(remainingTime === null || finite(remainingTime)) ||
    (remainingTime !== null &&
      (value.state !== "RUNNING" ||
        value.match !== "MATCHED" ||
        !value.map_ready))
  )
    throw Error("남은 시간 정보를 확인하지 못했어요.");
  if (!(
    next === null ||
    (record(next) &&
      text(next.id, 200) &&
      text(next.text, 4096) &&
      finite(next.distance_m) && (next.type === undefined || integer(next.type)) &&
      (next.destination_distance_m === undefined || finite(next.destination_distance_m)))
  ))
    throw Error("다음 안내 정보를 확인하지 못했어요.");
  if (value.state !== "RUNNING" && next !== null)
    throw Error("중지된 안내 응답을 차단했어요.");
  if (next !== null && (value.match !== "MATCHED" || !value.map_ready))
    throw Error("지도·위치가 확인되지 않은 안내를 차단했어요.");
  if (value.revision <= revision) return null;
  const liveFix = value.source === "LIVE" && !cleanupPending && value.precise_permission === true && gpsEnabled !== false &&
    ["STARTING", "RUNNING", "LOCATION_UNCERTAIN", "REROUTE_LOCATING", "REROUTE_REQUIRED"].includes(String(value.state));
  const postedLimit = liveFix && value.map_ready === true && value.state === "RUNNING" && value.match === "MATCHED" &&
    typeof value.speed_limit_kmh === "number" && Number.isInteger(value.speed_limit_kmh) &&
    value.speed_limit_kmh >= 10 && value.speed_limit_kmh <= 130 ? value.speed_limit_kmh : null;
  return {
    ...value,
    background_supported: backgroundSupported,
    background_active: backgroundActive,
    background_rerouting: backgroundRerouting,
    completion_kind: completion,
    cleanup_pending: cleanupPending,
    reroute_retry_after_ms: retryAfter,
    gps_enabled: gpsEnabled,
    location_settings_supported: settingsSupported,
    location_issue: issue,
    location_recovery: recovery,
    remaining_saved_sec: remainingTime,
    current_position_label: value.source === "LIVE" && value.state === "RUNNING" &&
      value.match === "MATCHED" && value.map_ready && text(value.current_position_label, 50)
      ? value.current_position_label : null,
    current_road: typeof value.current_road === "string" && value.current_road.length <= 120
      ? value.current_road : null,
    speed_valid_until_ms: liveFix && integer(value.speed_valid_until_ms) ? value.speed_valid_until_ms : null,
    current_speed_kmh: liveFix && integer(value.current_speed_kmh) ? value.current_speed_kmh : null,
    speed_limit_kmh: postedLimit,
    overspeed: value.overspeed === true && postedLimit !== null && integer(value.current_speed_kmh) &&
      value.current_speed_kmh > postedLimit && integer(value.speed_valid_until_ms) && value.speed_valid_until_ms > Date.now(),
  } as NativeGuidanceState;
}
export function parsePreparedGuidance(
  value: unknown,
  identity: GuidanceIdentity,
): PreparedGuidance {
  parseGuidanceState(value, identity);
  return parseSelectionGeometry(value, identity);
}
function parseSelectionGeometry(
  value: unknown,
  identity: GuidanceIdentity,
): PreparedGuidance {
  if (
    !record(value) ||
    !Array.isArray(value.geometry) ||
    value.geometry.length < 2 ||
    value.geometry.length > MAX_ROUTE_POINTS ||
    !value.geometry.every(
      (p) =>
        record(p) &&
        typeof p.latitude === "number" &&
        typeof p.longitude === "number" &&
        validPoint(p as LatLng),
    ) ||
    !finite(value.distance_m) ||
    !finite(value.duration_sec) ||
    !(value.received_at === null || text(value.received_at, 80))
  )
    throw Error("저장 경로의 지도 정보를 확인하지 못했어요.");
  return {
    ...identity,
    geometry: value.geometry as LatLng[],
    destination: validPoint(value.destination) ? value.destination : undefined,
    traffic_segments: parseTrafficSegments(
      value.traffic_segments,
      value.geometry.length,
    ),
    distance_m: value.distance_m,
    duration_sec: value.duration_sec,
    received_at: value.received_at as string | null,
  };
}
/** Native-owned service may advance several versions while the WebView is hidden. */
export function parseSynchronizedGuidance(
  value: unknown,
  base: GuidanceIdentity,
): PreparedGuidance {
  if (
    !record(value) ||
    value.owner !== base.owner ||
    !integer(value.route_version) ||
    value.route_version < base.route_version ||
    value.route_version > 999999 ||
    typeof value.search_id !== "string" ||
    !/^[a-zA-Z0-9-]{1,80}$/.test(value.search_id) ||
    typeof value.route_id !== "string" ||
    !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value.route_id) ||
    (value.route_version === base.route_version &&
      (value.search_id !== base.search_id || value.route_id !== base.route_id))
  )
    throw Error("현재 안내 경로의 소유자·버전을 확인하지 못했어요.");
  return parseSelectionGeometry(value, {
    owner: base.owner,
    search_id: value.search_id,
    route_id: value.route_id,
    route_version: value.route_version,
  });
}
export async function prepareSelectedGuidance(
  identity: GuidanceIdentity,
  signal: AbortSignal,
) {
  try {
    const value = await nativeRequest("navigation.prepare", identity, signal);
    if (signal.aborted) throw Error("안내 준비가 취소됐어요.");
    return parsePreparedGuidance(value, identity);
  } catch (error) {
    void nativeRequest("navigation.close", { owner: identity.owner }).catch(
      () => {},
    );
    throw error;
  }
}

export function parseReroutedGuidance(
  value: unknown,
  base: GuidanceIdentity,
  requestId: string,
): PreparedGuidance {
  if (
    !record(value) ||
    value.owner !== base.owner ||
    value.request_id !== requestId ||
    value.base_search_id !== base.search_id ||
    value.base_route_id !== base.route_id ||
    value.base_route_version !== base.route_version ||
    value.route_version !== base.route_version + 1 ||
    !text(value.search_id, 80) ||
    !value.search_id ||
    !text(value.route_id, 128) ||
    !value.route_id ||
    value.state !== "READY" ||
    value.map_ready !== false ||
    value.next !== null
  )
    throw Error("새 경로의 요청·버전을 확인하지 못했어요.");
  return parsePreparedGuidance(value, {
    owner: base.owner,
    search_id: value.search_id,
    route_id: value.route_id,
    route_version: base.route_version + 1,
  });
}

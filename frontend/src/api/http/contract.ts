// backend/app/main.py, models.py 응답 계약에 맞춘 화면 어댑터.
// 서버 필드를 변환하며 추천 규칙을 재계산하지 않는다.
import type {
  CongestionLevel,
  LatLng,
  Place,
  PreferenceLevel,
  Preferences,
  RouteAnalysis,
  RouteCandidate,
} from "../../types/driveUp";
import { ApiError } from "../errors";
import type { OnboardingState, RoadAddress } from "../types";
import { validGeometry, validPoint } from "../../map/geometry";
import { parseTrafficSegments } from "../../map/traffic";
import { parseIncidentHistory, parseIncidentReport } from "../../map/routeIncidents";
import { publicRouteText } from "../../lib/publicRouteText";

type Json = Record<string, unknown>;

const fail = (what: string): never => {
  throw new ApiError("contract", `서버 응답 형식을 해석할 수 없어요: ${what}`);
};
const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (o: Json, k: string, where: string) =>
  typeof o[k] === "string" ? (o[k] as string) : fail(`${where}.${k}`);
const num = (o: Json, k: string, where: string) =>
  typeof o[k] === "number" && Number.isFinite(o[k])
    ? (o[k] as number)
    : fail(`${where}.${k}`);

const optNum = (o: Json, k: string) =>
  typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : null;
const optStr = (o: Json, k: string) =>
  typeof o[k] === "string" ? (o[k] as string) : null;

// ── 장소 ──────────────────────────────────────────────
export function parseRoadAddress(raw: unknown): RoadAddress {
  if (!isObj(raw)) return fail("road_address");
  return {
    road_address: optStr(raw, "road_address")?.trim() ?? "",
    road_name: optStr(raw, "road_name")?.trim() ?? "",
    locality: optStr(raw, "locality")?.trim() ?? "",
  };
}

export function parsePlace(raw: unknown, where = "place"): Place {
  if (!isObj(raw)) return fail(where);
  // 숫자 ID는 화면의 문자열 ID로 정규화한다.
  const id =
    typeof raw.id === "number" ? String(raw.id) : str(raw, "id", where);
  return {
    id,
    name: str(raw, "name", where),
    address: str(raw, "address", where),
    latitude: num(raw, "latitude", where),
    longitude: num(raw, "longitude", where),
  };
}

export function parsePlaceList(raw: unknown): Place[] {
  if (!isObj(raw) || !Array.isArray(raw.items)) return fail("places.items");
  return raw.items.map((p, i) => parsePlace(p, `places[${i}]`));
}

// ── 운전 성향 ─────────────────────────────────────────
const level = (o: Json, k: string): PreferenceLevel => {
  const v = num(o, k, "preferences");
  return Number.isInteger(v) && v >= 0 && v <= 4
    ? (v as PreferenceLevel)
    : fail(`preferences.${k} 범위(0~4)`);
};

export function parsePreferences(raw: unknown): Preferences {
  if (!isObj(raw)) return fail("preferences");
  const extra = num(raw, "max_extra_minutes", "preferences");
  if (extra < 0 || extra > 30) fail("preferences.max_extra_minutes 범위(0~30)");
  const per100km =
    raw.max_extra_minutes_per_100km == null
      ? undefined
      : num(raw, "max_extra_minutes_per_100km", "preferences");
  if (
    per100km !== undefined &&
    (!Number.isInteger(per100km) || per100km < 0 || per100km > 30)
  )
    fail("preferences.max_extra_minutes_per_100km 범위(0~30)");
  return {
    left_turn: level(raw, "left_turn"),
    uturn: level(raw, "uturn"),
    congestion: level(raw, "congestion"),
    max_extra_minutes: extra,
    ...(per100km === undefined
      ? {}
      : { max_extra_minutes_per_100km: per100km }),
    ...(raw.right_turn == null ? {} : { right_turn: level(raw, "right_turn") }),
    ...(raw.complex_maneuver == null
      ? {}
      : { complex_maneuver: level(raw, "complex_maneuver") }),
  };
}

export function parseOnboardingState(raw: unknown): OnboardingState {
  if (!isObj(raw) || (raw.status !== "required" && raw.status !== "finished"))
    return fail("onboarding.status");
  return {
    status: raw.status,
    preferences: parsePreferences(raw.preferences),
  };
}

// ── 경로 비교 ─────────────────────────────────────────

// 서버: id, left_turns, uturns. 혼잡은 0~1 수치 그대로 표시.
export const ROUTE_ITEM_FIELDS = {
  id: "id",
  durationSec: "duration_sec",
  distanceM: "distance_m",
  leftTurnCount: "left_turns",
  uturnCount: "uturns",
  congestion: "congestion",
  geometry: "geometry",
} as const;

function parseCongestion(v: unknown): CongestionLevel | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1
    ? v
    : null;
}

function parseGeometry(v: unknown): LatLng[] | null {
  return validGeometry(v) ? v : null;
}

function parseRoadMix(raw: unknown): RouteCandidate["road_mix"] {
  if (!isObj(raw)) return undefined;
  const expressway = optNum(raw, "expressway_pct");
  const national = optNum(raw, "national_pct");
  const other = optNum(raw, "other_pct");
  const unknown = optNum(raw, "unknown_pct");
  if (expressway === null || national === null || other === null || unknown === null ||
      [expressway, national, other, unknown].some(value => value < 0 || value > 100) ||
      Math.abs(expressway + national + other + unknown - 100) > .01 || unknown === 100) return undefined;
  return { expressway_pct: expressway, national_pct: national, other_pct: other, unknown_pct: unknown };
}

function parseAccidentHotspots(raw: unknown): RouteCandidate["accident_hotspots"] {
  if (!isObj(raw) || !Array.isArray(raw.items) || raw.items.length > 1000) return undefined;
  const year = optNum(raw, "year");
  if (year === null || !Number.isInteger(year) || year < 2000 || year > 2100) return undefined;
  const items: NonNullable<RouteCandidate["accident_hotspots"]>["items"] = [];
  const ids = new Set<string>();
  for (const item of raw.items) {
    if (!isObj(item) || typeof item.id !== "string" || !item.id || ids.has(item.id) ||
        typeof item.name !== "string" || !item.name.trim() || item.name.length > 200 ||
        (item.kind !== "보행어린이" && item.kind !== "보행노인" && item.kind !== "자전거")) return undefined;
    const count = optNum(item, "accident_count");
    const distance = optNum(item, "distance_m");
    if (count === null || !Number.isSafeInteger(count) || count < 1 ||
        distance === null || !Number.isSafeInteger(distance) || distance < 0) return undefined;
    const point = { latitude: item.latitude, longitude: item.longitude };
    items.push({ id: item.id, name: item.name, kind: item.kind, accident_count: count, distance_m: distance,
      ...(validPoint(point) ? { point } : {}),
    });
    ids.add(item.id);
  }
  return { year, items };
}

function parseRouteItem(raw: unknown, i: number): RouteCandidate {
  const where = `routes[${i}]`;
  if (!isObj(raw)) return fail(where);
  const f = ROUTE_ITEM_FIELDS;
  const idRaw = raw[f.id];
  const id =
    typeof idRaw === "number"
      ? String(idRaw)
      : typeof idRaw === "string"
        ? idRaw
        : fail(`${where}.${f.id}`);
  const geometry = parseGeometry(raw[f.geometry]);
  return {
    id,
    label: `${i + 1}차 후보`,
    duration_sec: optNum(raw, f.durationSec),
    distance_m: optNum(raw, f.distanceM),
    left_turn_count: optNum(raw, f.leftTurnCount),
    right_turn_count: optNum(raw, "right_turns"),
    burden_score: optNum(raw, "burden_score"),
    complex_maneuvers: optNum(raw, "complex_maneuvers"),
    toll_krw: optNum(raw, "toll_krw"),
    traffic_comparable: isObj(raw.data_quality) && raw.data_quality.traffic_comparable === true,
    within_time_budget:
      typeof raw.within_time_budget === "boolean"
        ? raw.within_time_budget
        : undefined,
    selection_basis: raw.selection_basis === "fastest" || raw.selection_basis === "burden_reduction" || raw.selection_basis === "comparison"
      ? raw.selection_basis : undefined,
    uturn_count: optNum(raw, f.uturnCount),
    congestion: parseCongestion(raw[f.congestion]),
    incidents: parseIncidentReport(raw.incidents),
    road_mix: parseRoadMix(raw.road_mix),
    accident_hotspots: parseAccidentHotspots(raw.accident_hotspots),
    incident_history: parseIncidentHistory(raw.incident_history),
    geometry,
    traffic_segments: parseTrafficSegments(
      raw.traffic_segments,
      geometry?.length ?? 0,
    ),
  };
}

const optId = (o: Json, k: string) =>
  typeof o[k] === "number" ? String(o[k]) : optStr(o, k);

function parseRouteFields(raw: unknown) {
  if (!isObj(raw)) return fail("routes/analyze 응답");
  if (!Array.isArray(raw.routes)) return fail("routes");
  const routes = raw.routes.map(parseRouteItem);
  const ids = new Set(routes.map((r) => r.id));
  const fastest = optId(raw, "fastest_route_id");
  const recommended = optId(raw, "recommended_route_id");
  // 응답 안에서 가리키는 경로가 실제 후보 목록에 없으면 표시하지 않고 오류로 처리한다.
  if (fastest !== null && !ids.has(fastest))
    fail("fastest_route_id 가 routes 에 없음");
  if (recommended !== null && !ids.has(recommended))
    fail("recommended_route_id 가 routes 에 없음");
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings
        .filter((w): w is string => typeof w === "string")
        .map(publicRouteText)
    : [];
  const result = {
    mode: str(raw, "mode", "analyze"),
    status: str(raw, "status", "analyze"),
    fastest_route_id: fastest,
    recommended_route_id: recommended,
    allowed_extra_sec:
      typeof raw.allowed_extra_sec === "number" &&
      Number.isSafeInteger(raw.allowed_extra_sec) &&
      raw.allowed_extra_sec >= 0
        ? raw.allowed_extra_sec
        : undefined,
    used_traffic:
      typeof raw.used_traffic === "boolean" ? raw.used_traffic : undefined,
    score_version: typeof raw.score_version === "string" ? raw.score_version : undefined,
    routes,
    reason: optStr(raw, "reason"),
    warnings,
  };
  return { raw, result };
}

export function parseRouteAnalysis(input: unknown): RouteAnalysis {
  const { raw, result } = parseRouteFields(input);
  return {
    ...result,
    search_id:
      raw.search_id === null && result.routes.length === 0
        ? ""
        : str(raw, "search_id", "analyze"),
  };
}

export type SavedRouteAnalysis = Omit<RouteAnalysis, "search_id"> & {
  search_id: null;
};

/** Standalone exports have no search record: display only, never start a session. */
export function parseSavedRouteAnalysis(input: unknown): SavedRouteAnalysis {
  const { raw, result } = parseRouteFields(input);
  if (
    result.mode !== "REPLAY" ||
    raw.search_id !== null ||
    result.routes.length === 0 ||
    result.routes.some((route) => !route.geometry)
  )
    return fail("저장된 실제 경로 표시용 응답");
  return { ...result, search_id: null };
}

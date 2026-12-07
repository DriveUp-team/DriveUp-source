import { abortError, ApiError } from "../api/errors";
import { MAX_ROUTE_POINTS } from "../map/geometry";
import { parseTrafficSegments } from "../map/traffic";
import type {
  LatLng,
  Preferences,
  RouteCandidate,
  TrafficSegment,
} from "../types/driveUp";

export type MemberLocationSource = "LIVE" | "REPLAY";
export type MemberCompletion =
  "ABORTED" | "ARRIVAL_ESTIMATED" | "REPLAY_FINISHED";
export type MemberNavigationState =
  "READY" | "NAVIGATING" | "REROUTING" | MemberCompletion;
export type MemberPassageFix = MemberFix & { speed_mps?: number; speed_accuracy_mps?: number };
export type MemberFix = LatLng & { accuracy_m: number; observed_at_ms: number };
export const tripRewardLabels = {
  arrival: "목적지 도착",
  left: "좌회전",
  right: "우회전",
  merge: "합류",
  unprotected_left: "비보호 좌회전",
  unsignalized: "무신호 교차로",
  speed_compliant: "제한속도 준수",
  school_speed_compliant: "어린이 보호구역 제한속도 준수",
} as const;
type TripRewardItem = {
  kind: keyof typeof tripRewardLabels;
  count: number;
  xp: number;
};

type MemberNavigationReward =
  | { reward_status: "NOT_CONNECTED"; awarded_xp?: null }
  | { reward_status: "NO_REWARD"; awarded_xp: 0 }
  | { reward_status: "AWARDED"; awarded_xp: number };

export type MemberNavigationAttempt = {
  id: string;
  search_id: string;
  route_id: string;
  route_version: number;
  reroute_generation: number;
  location_source: MemberLocationSource;
  state: MemberNavigationState;
  started_at: string;
  finished_at: string | null;
  completion_id: string | null;
  completion_kind: MemberCompletion | null;
  route_source: "REAL";
  distance_m: number;
  duration_sec: number;
  distance_kind: "PLANNED_ROUTE";
  location_evidence: "CLIENT_REPORTED";
  resume_requires_location_check: boolean;
  supports_reroute_course?: boolean;
  supports_passage_samples?: boolean;
  supports_distance_samples?: boolean;
  driven_distance_m?: number | null;
  driven_distance_partial?: boolean;
  reward_breakdown?: TripRewardItem[];
} & MemberNavigationReward;
export type MemberGuide = LatLng & {
  guide_id: string;
  source_index: number;
  type: number;
  text: string;
  route_distance_m: number;
  geometry_index: number;
};
export type MemberGuidanceBundle = {
  navigation_attempt_id: string;
  search_id: string;
  route_id: string;
  route_version: number;
  stored_route_version: 1;
  location_source: MemberLocationSource;
  route_source: "REAL";
  geometry: LatLng[];
  traffic_segments?: TrafficSegment[];
  speed_limits?: { start: number; end: number; kmh: number }[];
  accident_hotspot_distances_m?: number[];
  road_names?: { from: number; to: number; name: string }[];
  guides: MemberGuide[];
  distance_m: number;
  duration_sec: number;
  received_at: string;
  request_snapshot: {
    origin: LatLng;
    destination: LatLng;
    preferences: Preferences;
  };
};
export type MemberNavigationHistory = {
  items: MemberNavigationAttempt[];
  next_cursor: number | null;
};
export type MemberNavigationRequest = {
  method?: "GET" | "POST";
  body?: unknown;
  signal?: AbortSignal;
};
/** The verified login session owns credentials and rejects replies after account changes. */
export type MemberNavigationRequester = (
  path: string,
  options: MemberNavigationRequest,
) => Promise<unknown>;
export type MemberStartInput = {
  request_id: string;
  search_id: string;
  route_id: string;
  location_source: MemberLocationSource;
};
export interface MemberNavigationClient {
  create(
    input: MemberStartInput,
    signal?: AbortSignal,
  ): Promise<MemberNavigationAttempt>;
  active(signal?: AbortSignal): Promise<MemberNavigationAttempt | null>;
  get(id: string, signal?: AbortSignal): Promise<MemberNavigationAttempt>;
  history(
    query?: { limit?: number; before?: number },
    signal?: AbortSignal,
  ): Promise<MemberNavigationHistory>;
  guidance(
    attempt: MemberNavigationAttempt,
    signal?: AbortSignal,
  ): Promise<MemberGuidanceBundle>;
  samples?(attempt: MemberNavigationAttempt, fixes: readonly MemberPassageFix[], signal?: AbortSignal): Promise<void>;
  matched(
    attempt: MemberNavigationAttempt,
    fix: MemberFix,
    signal?: AbortSignal,
  ): Promise<MemberNavigationAttempt>;
  reroute(
    attempt: MemberNavigationAttempt,
    input: { request_id: string; fix: MemberFix; course_deg?: number },
    signal?: AbortSignal,
  ): Promise<{
    request_id: string;
    attempt: MemberNavigationAttempt;
    bundle: MemberGuidanceBundle;
  }>;
  finish(
    attempt: MemberNavigationAttempt,
    input: { outcome: MemberCompletion; fixes?: MemberFix[] },
    signal?: AbortSignal,
  ): Promise<MemberNavigationAttempt>;
}

const PREFIX = "/api/v1/navigation/sessions";
const ENDED: ReadonlySet<string> = new Set([
  "ABORTED",
  "ARRIVAL_ESTIMATED",
  "REPLAY_FINISHED",
]);
const STATES: ReadonlySet<string> = new Set([
  "READY",
  "NAVIGATING",
  "REROUTING",
  ...ENDED,
]);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 128): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;
const number = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const integer = (v: unknown, min = 0): v is number =>
  number(v) && Number.isSafeInteger(v) && v >= min;
const timestamp = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT.*(?:Z|\+00:00)$/.test(v) &&
  Number.isFinite(Date.parse(v));
const point = (v: unknown): v is LatLng & Record<string, unknown> =>
  record(v) &&
  typeof v.latitude === "number" &&
  Number.isFinite(v.latitude) &&
  Math.abs(v.latitude) <= 90 &&
  typeof v.longitude === "number" &&
  Number.isFinite(v.longitude) &&
  Math.abs(v.longitude) <= 180;
function requireContract(
  condition: unknown,
  message = "회원 안내 응답을 확인하지 못했어요. 다시 시도해 주세요.",
): asserts condition {
  if (!condition) throw new ApiError("contract", message);
}
function sameIdentity(a: MemberNavigationAttempt, b: MemberNavigationAttempt) {
  requireContract(
    a.id === b.id &&
      a.search_id === b.search_id &&
      a.route_id === b.route_id &&
      a.route_version === b.route_version &&
      a.location_source === b.location_source,
  );
}
export const isMemberNavigationEnded = (attempt: MemberNavigationAttempt) =>
  ENDED.has(attempt.state);

export function parseMemberNavigationAttempt(
  value: unknown,
): MemberNavigationAttempt {
  requireContract(record(value));
  const ended = ENDED.has(String(value.state));
  const rewardValid =
    (value.reward_status === "NOT_CONNECTED" && value.awarded_xp == null) ||
    (value.reward_status === "NO_REWARD" && ended && value.awarded_xp === 0) ||
    (value.reward_status === "AWARDED" &&
      value.state === "ARRIVAL_ESTIMATED" &&
      value.location_source === "LIVE" &&
      integer(value.awarded_xp, 1));
  requireContract(
    text(value.id, 80) &&
      text(value.search_id, 80) &&
      text(value.route_id) &&
      integer(value.route_version, 1) &&
      value.route_version < 1_000_000 &&
      integer(value.reroute_generation) &&
      ["LIVE", "REPLAY"].includes(String(value.location_source)) &&
      STATES.has(String(value.state)) &&
      timestamp(value.started_at) &&
      (value.finished_at === null || timestamp(value.finished_at)) &&
      value.route_source === "REAL" &&
      number(value.distance_m) &&
      number(value.duration_sec) &&
      value.distance_kind === "PLANNED_ROUTE" &&
      value.location_evidence === "CLIENT_REPORTED" &&
      rewardValid &&
      value.resume_requires_location_check === !ended &&
      (ended
        ? value.completion_kind === value.state &&
          value.completion_id === `navigation-completion/${value.id}` &&
          timestamp(value.finished_at)
        : value.completion_kind === null &&
          value.completion_id === null &&
          value.finished_at === null) &&
      (value.state !== "ARRIVAL_ESTIMATED" ||
        value.location_source === "LIVE") &&
      (value.state !== "REPLAY_FINISHED" || value.location_source === "REPLAY"),
  );
  // Older sessions only stored the total. Incomplete or newer breakdowns must
  // not invalidate a saved trip or present a partial list as the full award.
  const { reward_breakdown, ...summary } = value;
  if (value.reward_status === "AWARDED" && Array.isArray(reward_breakdown)) {
    const kinds = new Set<string>();
    const valid = reward_breakdown.every((item) => {
      if (!record(item) || typeof item.kind !== "string" ||
          !Object.prototype.hasOwnProperty.call(tripRewardLabels, item.kind) ||
          kinds.has(item.kind) || !integer(item.count, 1) || !integer(item.xp, 1))
        return false;
      kinds.add(item.kind);
      return true;
    });
    if (valid && reward_breakdown.reduce((sum, item) => sum + item.xp, 0) === value.awarded_xp)
      return value as MemberNavigationAttempt;
  }
  return summary as MemberNavigationAttempt;
}

export function parseMemberGuidanceBundle(
  value: unknown,
  attempt: MemberNavigationAttempt,
): MemberGuidanceBundle {
  requireContract(
    !isMemberNavigationEnded(attempt),
    "종료한 안내는 다시 시작할 수 없어요.",
  );
  requireContract(
    record(value) &&
      value.schema === 1 &&
      value.navigation_attempt_id === attempt.id &&
      value.search_id === attempt.search_id &&
      value.route_id === attempt.route_id &&
      value.route_version === attempt.route_version &&
      value.stored_route_version === 1 &&
      value.location_source === attempt.location_source &&
      value.route_source === "REAL" &&
      timestamp(value.received_at) &&
      record(value.request_snapshot) &&
      point(value.request_snapshot.origin) &&
      point(value.request_snapshot.destination) &&
      record(value.request_snapshot.preferences) &&
      record(value.raw_route) &&
      record(value.raw_route.summary) &&
      Array.isArray(value.raw_route.sections) &&
      value.raw_route.sections.length > 0 &&
      Array.isArray(value.guides) &&
      value.guides.length >= 2 &&
      value.guides.length <= 20000,
  );
  const summary = value.raw_route.summary;
  requireContract(
    number(summary.distance) &&
      summary.distance === attempt.distance_m &&
      number(summary.duration) &&
      summary.duration === attempt.duration_sec,
  );
  const geometry: LatLng[] = [];
  const roadNames: NonNullable<MemberGuidanceBundle["road_names"]> = [];
  let sectionDistance = 0;
  for (const section of value.raw_route.sections) {
    requireContract(
      record(section) &&
        integer(section.distance) &&
        Array.isArray(section.roads) &&
        section.roads.length > 0,
    );
    sectionDistance += section.distance;
    for (const road of section.roads) {
      requireContract(
        record(road) &&
          Array.isArray(road.vertexes) &&
          road.vertexes.length >= 4 &&
          road.vertexes.length % 2 === 0,
      );
      const from = geometry.length;
      for (let i = 0; i < road.vertexes.length; i += 2) {
        const p = {
          longitude: road.vertexes[i],
          latitude: road.vertexes[i + 1],
        };
        requireContract(point(p) && geometry.length < MAX_ROUTE_POINTS);
        // Keep source vertices, including shared road endpoints: geometry_index refers to them.
        geometry.push(p);
      }
      if (typeof road.name === "string" && road.name.trim() && road.name.length <= 120)
        roadNames.push({ from, to: geometry.length - 1, name: road.name.trim() });
    }
  }
  // The backend tolerates 1m between section totals and the planned summary,
  // and separately 1m between the last guide and the final section endpoint.
  requireContract(Math.abs(sectionDistance - attempt.distance_m) <= 1);
  const speedLimits: NonNullable<MemberGuidanceBundle["speed_limits"]> = [];
  if (attempt.location_source === "LIVE" && Array.isArray(value.speed_limits) &&
      value.speed_limits.length <= 2000) {
    let previousEnd = 0;
    for (const span of value.speed_limits) {
      if (!record(span) || !number(span.start) || !number(span.end) ||
          span.start < previousEnd || span.end <= span.start || span.end > 1 ||
          typeof span.kmh !== "number" || !Number.isInteger(span.kmh) ||
          span.kmh < 10 || span.kmh > 130) {
        speedLimits.length = 0;
        break;
      }
      previousEnd = span.end;
      speedLimits.push({ start: span.start, end: span.end, kmh: span.kmh });
    }
  }
  let lastIndex = -1;
  let lastDistance = -1;
  const ids = new Set<string>();
  const guides: MemberGuide[] = value.guides.map((guide, i) => {
    requireContract(
      record(guide) &&
        text(guide.guide_id, 200) &&
        !ids.has(guide.guide_id) &&
        guide.source_index === i &&
        typeof guide.type === "number" &&
        Number.isSafeInteger(guide.type) &&
        text(guide.text, 4096) &&
        point(guide) &&
        integer(guide.geometry_index) &&
        guide.geometry_index < geometry.length &&
        guide.geometry_index >= lastIndex &&
        number(guide.route_distance_m) &&
        guide.route_distance_m >= lastDistance &&
        guide.route_distance_m <= sectionDistance,
    );
    const anchor = geometry[guide.geometry_index];
    requireContract(
      anchor.latitude === guide.latitude &&
        anchor.longitude === guide.longitude,
    );
    lastIndex = guide.geometry_index;
    lastDistance = guide.route_distance_m;
    ids.add(guide.guide_id);
    return guide as MemberGuide;
  });
  requireContract(
    guides[0].route_distance_m === 0 &&
      Math.abs(guides[guides.length - 1].route_distance_m - sectionDistance) <=
        1,
  );
  return {
    navigation_attempt_id: attempt.id,
    search_id: attempt.search_id,
    route_id: attempt.route_id,
    route_version: attempt.route_version,
    stored_route_version: 1,
    location_source: attempt.location_source,
    route_source: "REAL",
    geometry,
    traffic_segments:
      attempt.location_source === "LIVE"
        ? parseTrafficSegments(value.traffic_segments, geometry.length)
        : undefined,
    guides,
    speed_limits: speedLimits,
    accident_hotspot_distances_m:
      attempt.location_source === "LIVE" &&
      Array.isArray(value.accident_hotspot_distances_m) &&
      value.accident_hotspot_distances_m.length <= 1000
        ? [...new Set(value.accident_hotspot_distances_m.filter(
            (distance): distance is number => integer(distance) && distance <= attempt.distance_m,
          ))].sort((a, b) => a - b)
        : undefined,
    road_names: roadNames,
    distance_m: attempt.distance_m,
    duration_sec: attempt.duration_sec,
    received_at: value.received_at,
    request_snapshot:
      value.request_snapshot as MemberGuidanceBundle["request_snapshot"],
  };
}

/** Generate once for one start/reroute action; keep the same input and ID for a retry. */
export function newMemberNavigationRequestId(): string {
  return crypto.randomUUID();
}
export function createMemberNavigationClient(
  requester: MemberNavigationRequester,
): MemberNavigationClient {
  async function request(path: string, options: MemberNavigationRequest = {}) {
    if (options.signal?.aborted) throw abortError();
    const value = await requester(path, options);
    if (options.signal?.aborted) throw abortError();
    return value;
  }
  const route = (id: string, suffix = "") => {
    requireContract(text(id, 80));
    return `${PREFIX}/${encodeURIComponent(id)}${suffix}`;
  };
  const post = (path: string, body: unknown, signal?: AbortSignal) =>
    request(path, { method: "POST", body, signal });
  const checkRequestId = (id: unknown) =>
    requireContract(typeof id === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(id));
  const checkFix = (fix: unknown) =>
    requireContract(
      point(fix) &&
        record(fix) &&
        number(fix.accuracy_m) &&
        fix.accuracy_m > 0 &&
        fix.accuracy_m <= 30 &&
        integer(fix.observed_at_ms, 1),
      "정확한 최신 위치가 필요해요.",
    );
  return {
    async create(input, signal) {
      checkRequestId(input.request_id);
      requireContract(
        text(input.search_id, 80) &&
          text(input.route_id) &&
          ["LIVE", "REPLAY"].includes(input.location_source),
      );
      const result = parseMemberNavigationAttempt(
        await post(PREFIX, input, signal),
      );
      requireContract(result.location_source === input.location_source);
      // An idempotent start retry may return the same attempt after a later reroute.
      if (result.reroute_generation === 0)
        requireContract(
          result.search_id === input.search_id &&
            result.route_id === input.route_id,
        );
      return result;
    },
    async active(signal) {
      const value = await request(`${PREFIX}/active`, { signal });
      requireContract(record(value) && "attempt" in value);
      if (value.attempt === null) return null;
      const result = parseMemberNavigationAttempt(value.attempt);
      requireContract(!isMemberNavigationEnded(result));
      return result;
    },
    async get(id, signal) {
      const result = parseMemberNavigationAttempt(
        await request(route(id), { signal }),
      );
      requireContract(result.id === id);
      return result;
    },
    async history(query = {}, signal) {
      const limit = query.limit ?? 20;
      requireContract(
        integer(limit, 1) &&
          limit <= 100 &&
          (query.before === undefined || integer(query.before, 1)),
      );
      const params = new URLSearchParams({ limit: String(limit) });
      if (query.before !== undefined)
        params.set("before", String(query.before));
      const value = await request(`${PREFIX}?${params}`, { signal });
      requireContract(
        record(value) &&
          Array.isArray(value.items) &&
          value.items.length <= limit &&
          (value.next_cursor === null ||
            (integer(value.next_cursor, 1) &&
              (query.before === undefined ||
                value.next_cursor < query.before))),
      );
      const items = value.items.map(parseMemberNavigationAttempt);
      requireContract(
        new Set(items.map((item) => item.id)).size === items.length,
      );
      return { items, next_cursor: value.next_cursor as number | null };
    },
    async guidance(attempt, signal) {
      return parseMemberGuidanceBundle(
        await request(route(attempt.id, "/guidance"), { signal }),
        attempt,
      );
    },
    async samples(attempt, fixes, signal) {
      requireContract((attempt.supports_distance_samples === true ||
        (attempt.supports_passage_samples === true && attempt.route_version === 1)) &&
        attempt.location_source === "LIVE" && attempt.state === "NAVIGATING" && fixes.length > 0 && fixes.length <= 24);
      const reply = await post(route(attempt.id, "/samples"), {route_version: attempt.route_version, fixes}, signal);
      requireContract(record(reply) && reply.accepted === true);
    },
    async matched(attempt, fix, signal) {
      checkFix(fix);
      requireContract(!isMemberNavigationEnded(attempt));
      const result = parseMemberNavigationAttempt(
        await post(
          route(attempt.id, "/matched"),
          { route_version: attempt.route_version, fix },
          signal,
        ),
      );
      sameIdentity(result, attempt);
      requireContract(
        result.state === "NAVIGATING" &&
          result.reroute_generation === attempt.reroute_generation,
      );
      return result;
    },
    async reroute(attempt, input, signal) {
      checkRequestId(input.request_id);
      checkFix(input.fix);
      requireContract(
        attempt.location_source === "LIVE" &&
          ["READY", "NAVIGATING", "REROUTING"].includes(attempt.state),
      );
      const value = await post(
        route(attempt.id, "/reroute"),
        {
          route_version: attempt.route_version,
          generation: attempt.reroute_generation,
          request_id: input.request_id,
          fix: input.fix,
          ...(attempt.supports_reroute_course === true && input.course_deg !== undefined
            ? { course_deg: input.course_deg }
            : {}),
        },
        signal,
      );
      requireContract(record(value) && value.request_id === input.request_id);
      const result = parseMemberNavigationAttempt(value.attempt);
      requireContract(
        result.id === attempt.id &&
          result.location_source === "LIVE" &&
          result.state === "READY" &&
          result.route_version === attempt.route_version + 1 &&
          result.reroute_generation === attempt.reroute_generation + 1,
      );
      return {
        request_id: input.request_id,
        attempt: result,
        bundle: parseMemberGuidanceBundle(value.bundle, result),
      };
    },
    async finish(attempt, input, signal) {
      requireContract(ENDED.has(input.outcome));
      requireContract(
        (input.outcome !== "REPLAY_FINISHED" ||
          attempt.location_source === "REPLAY") &&
          (input.outcome !== "ARRIVAL_ESTIMATED" ||
            attempt.location_source === "LIVE"),
      );
      if (input.outcome === "ARRIVAL_ESTIMATED")
        requireContract(
          !!input.fixes && input.fixes.length >= 1 && input.fixes.length <= 3,
          "도착 당시의 위치가 필요해요.",
        );
      input.fixes?.forEach(checkFix);
      const result = parseMemberNavigationAttempt(
        await post(
          route(attempt.id, "/finish"),
          { route_version: attempt.route_version, ...input },
          signal,
        ),
      );
      requireContract(
        result.id === attempt.id &&
          result.location_source === attempt.location_source &&
          result.state === input.outcome,
      );
      if (input.outcome === "ABORTED")
        requireContract(result.route_version >= attempt.route_version);
      else sameIdentity(result, attempt);
      return result;
    },
  };
}

function memberRewardReason(attempt: MemberNavigationAttempt) {
  if (!isMemberNavigationEnded(attempt)) return "안내 종료 후 확인";
  if (attempt.reward_status === "AWARDED") return "주행 완료 보상";
  if (attempt.location_source === "REPLAY") return "가상 이동 보상 제외";
  if (attempt.reward_status === "NOT_CONNECTED") return "지급 기록 없음";
  if (attempt.state === "ABORTED") return "안내 중단으로 완료 보상 없음";
  if (attempt.state === "ARRIVAL_ESTIMATED" && attempt.route_version > 1)
    return "재탐색으로 경로 변경";
  return "지급된 경험치가 없어요.";
}

export function memberTripSummary(attempt: MemberNavigationAttempt) {
  const status: Record<MemberNavigationState, string> = {
    READY: "안내 준비",
    NAVIGATING: "안내 진행 중",
    REROUTING: "재탐색 중",
    ABORTED: "안내 중단",
    ARRIVAL_ESTIMATED: "주행 완료",
    REPLAY_FINISHED: "가상 이동 종료",
  };
  const rewardReason = memberRewardReason(attempt);
  const xp = attempt.awarded_xp;
  return {
    id: attempt.id,
    status: status[attempt.state],
    startedAt: Date.parse(attempt.started_at),
    finishedAt:
      attempt.finished_at === null ? null : Date.parse(attempt.finished_at),
    drivenDistanceM: attempt.location_source === "LIVE" && typeof attempt.driven_distance_m === "number" && integer(attempt.driven_distance_m)
      ? attempt.driven_distance_m : null,
    plannedDurationSec: attempt.duration_sec,
    rewardReason,
    rewardLabel: typeof xp === "number" ? `+${xp.toLocaleString("ko-KR")} XP · ${rewardReason}` : rewardReason,
  };
}

/** Restored summaries do not contain burden/turn counts. Never replace unknowns with zero. */
export function memberRouteFromBundle(
  bundle: MemberGuidanceBundle,
): RouteCandidate {
  return {
    id: bundle.route_id,
    label: "선택 경로",
    distance_m: bundle.distance_m,
    duration_sec: bundle.duration_sec,
    geometry: bundle.geometry,
    traffic_segments: bundle.traffic_segments,
    left_turn_count: null,
    right_turn_count: null,
    uturn_count: null,
    congestion: null,
    burden_score: null,
  };
}

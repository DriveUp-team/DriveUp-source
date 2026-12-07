// DriveUp 공통 데이터 타입.
// 화면·예시 구현·서버 구현이 모두 이 타입만 공유한다. 예시 데이터나 그림용 좌표는 여기에 두지 않는다.
// 필드 이름과 단위는 기존 DriveUp 서버(/api/v1)의 기본 데이터에 맞춘다.
//   시간: duration_sec(초) · 거리: distance_m(미터) · 좌표: latitude/longitude(WGS84 가정)
// 분·km 변환은 화면 표시 단계(src/lib/format.ts)에서만 한다.

export type LatLng = { latitude: number; longitude: number };

/** GET /api/v1/places 의 장소 항목 */
export type Place = LatLng & { id: string; name: string; address: string; deviceHeading?: number };

/** 0(부담 없음) ~ 4(부담 매우 큼) */
export type PreferenceLevel = 0 | 1 | 2 | 3 | 4;

/** GET /api/v1/preferences — 운전 성향 */
export type Preferences = {
  left_turn: PreferenceLevel;
  uturn: PreferenceLevel;
  congestion: PreferenceLevel;
  /** 0~30분 */
  max_extra_minutes: number;
  /** Optional per-100km allowance, 0~30 minutes. */
  max_extra_minutes_per_100km?: number;
  right_turn?: PreferenceLevel;
  complex_maneuver?: PreferenceLevel;
};

/** POST /api/v1/routes/analyze 요청 본문 */
export type RouteAnalyzeRequest = {
  origin: LatLng;
  destination: LatLng;
  preferences: Preferences;
};

/**
 * 혼잡 정보. 서버의 혼잡 데이터 형식은 확정되지 않았다(전체 명세 대조 필요).
 * null 은 '정보 없음'이며 절대 '원활'이나 0 으로 바꾸지 않는다.
 */
export type CongestionLevel = "원활" | "보통" | "혼잡" | number;

export type TrafficSegment = {
  start_index: number;
  end_index: number;
  level: "clear" | "slow" | "heavy";
};

export type RoadMix = {
  expressway_pct: number;
  national_pct: number;
  other_pct: number;
  unknown_pct: number;
};

export type AccidentHotspots = {
  year: number;
  items: {
    id: string;
    name: string;
    kind: "보행어린이" | "보행노인" | "자전거";
    accident_count: number;
    distance_m: number;
    point?: LatLng;
  }[];
};

export type IncidentSource = "its" | "gyeonggi";

export type RouteIncident = LatLng & {
  source?: IncidentSource;
  kind: "accident" | "construction";
  road: string;
  distance_m: number;
  restriction: string;
};
export type IncidentHistory = {
  source: "its";
  checked_at: string;
  items: RouteIncident[];
};

export type IncidentReport = {
  source?: IncidentSource | "its_and_gyeonggi";
  status: "available" | "partial" | "unavailable";
  items: RouteIncident[];
  checkedAt?: string;
  validUntilMs?: number;
};

/**
 * 경로 후보 1개. 단위 필드(duration_sec, distance_m)만 서버 기준으로 확정됐고,
 * 나머지 항목의 서버 필드 이름은 미확정이다(src/api/http/contract.ts 참고).
 * 값이 없으면 null('정보 없음')로 둔다.
 */
export type RouteCandidate = {
  id: string;
  /** 화면 표시용 이름 (예: '1차 후보') */
  label: string;
  duration_sec: number | null;
  distance_m: number | null;
  left_turn_count: number | null;
  right_turn_count?: number | null;
  burden_score?: number | null;
  complex_maneuvers?: number | null;
  toll_krw?: number | null;
  traffic_comparable?: boolean;
  within_time_budget?: boolean;
  selection_basis?: "fastest" | "burden_reduction" | "comparison";
  uturn_count: number | null;
  congestion: CongestionLevel | null;
  /** 실제 지도용 경로 좌표. 형식 미확정 — 예시 모드에서는 null. SVG 그림 경로와 무관하다. */
  geometry: LatLng[] | null;
  /** Exact ranges in geometry; unspecified edges have no traffic data. */
  traffic_segments?: TrafficSegment[];
  road_mix?: RoadMix;
  accident_hotspots?: AccidentHotspots;
  incidents?: IncidentReport;
  incident_history?: IncidentHistory;
};

/** POST /api/v1/routes/analyze 응답의 주요 정보 */
export type RouteAnalysis = {
  mode: string;
  status: string;
  search_id: string;
  fastest_route_id: string | null;
  /** 과거 저장 응답과의 호환 필드. 후보 선택은 사용자가 결정한다. */
  recommended_route_id: string | null;
  /** 이 비교에 실제로 적용한 추가 허용 시간(초). */
  allowed_extra_sec?: number;
  used_traffic?: boolean;
  score_version?: string;
  routes: RouteCandidate[];
  /** 서버에서 제공한 비교 상태 설명. */
  reason: string | null;
  warnings: string[];
};

export function isSamePlace(a: Place | null, b: Place | null): boolean {
  if (!a || !b) return false;
  return (
    a.id === b.id || (a.latitude === b.latitude && a.longitude === b.longitude)
  );
}

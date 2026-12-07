import type { MemberGuide, MemberGuidanceBundle } from "./memberNavigation";

export function maneuverAction(text: string, type?: number): string {
  const instruction = text.trim();
  if (!/^12시\s*방향$/.test(instruction)) return instruction;
  if (type === 41 || type === 81) return "회전교차로에서 12시 방향";
  return type === undefined || type === 0 || type === 29 ? "직진" : instruction;
}

export function spokenManeuver(text: string, distanceM: number, type?: number, brief = false): string {
  const parts = text.trim().match(/^(.+?\s방면)(?:으로)?\s+(.+)$/);
  const instruction = maneuverAction(parts?.[2] ?? text, type);
  const action = ["좌회전", "우회전", "유턴", "직진"].includes(instruction)
    ? `${instruction}하세요.`
    : /^(?:회전\s*교차로|로터리)에서 (?:오른쪽 |왼쪽 )?\d{1,2}시 방향$/.test(instruction)
    ? `${instruction}으로 나가세요.`
    : brief && /^(오른쪽|왼쪽) 방향$/.test(instruction)
    ? instruction.replace(" 방향", "으로 가세요.")
    : instruction;
  const keepDirection = !brief || /차(?:로|선)/.test(text.replace(/교차로/g, ""));
  const direction = parts && keepDirection ? text.trim().slice(0, -parts[2].length) + action : action;
  return `${spokenDistance(distanceM)}, ${direction}`;
}

export function spokenRouteDistance(distanceM: number) {
  return distanceM >= 1000 ? `${Math.round(distanceM / 100) / 10}킬로미터` : `${Math.round(distanceM / 10) * 10}미터`;
}

function spokenDistance(distanceM: number) {
  return distanceM < 15 ? "잠시 후" : `약 ${spokenRouteDistance(distanceM)} 앞`;
}

/** Route maneuver wording, not a measurement of current lane position or access. */
export function turnPreparationSpeech(type: number): string | null {
  if (type === 1) return "좌회전 차로를 확인해 주세요.";
  if (type === 2) return "우회전 차로를 확인해 주세요.";
  if (type === 3) return "유턴 가능 차로를 확인하고 준비해 주세요.";
  return null;
}

/** Quote a provider's lane instruction without turning it into lane geometry.
 * In particular, an instruction after a turn is not a current lane-change order.
 */
export function providerLanePreview(
  text: string,
  distanceM: number,
): string | null {
  if (
    !Number.isFinite(distanceM) ||
    distanceM <= 0 ||
    distanceM > 500 ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 4096 ||
    /[\u0000-\u001f\u007f]/.test(text) ||
    !/차(?:로|선)/.test(text.replace(/교차로/g, ""))
  )
    return null;
  return `${spokenDistance(distanceM)}, ${text.trim()}`;
}

/** Internal adapter input, not a REST response field. The adapter must verify
 * the selected route and the last intervening exit before preparationStartIndex.
 * laneStartIndex is where the specified lanes actually exist on that route.
 * Kakao REST text may mention lanes, but does not supply these structured facts.
 */
export type ConfirmedLanePreparation = {
  searchId: string;
  routeId: string;
  routeVersion: number;
  guideId: string;
  targetName: string;
  laneNumbers: readonly number[];
  preparationStartIndex: number;
  laneStartIndex: number;
  /** Optional precise interval, tied to this selected geometry/version.
   * Segment fractions avoid mixing NGII projected metres and client metrics.
   * When supplied it replaces the coarse index timing, never the evidence gate.
   */
  window?: {
    start: LaneGeometryAnchor;
    laneStart: LaneGeometryAnchor;
    end: LaneGeometryAnchor;
  };
};

export type LaneGeometryAnchor = { segmentIndex: number; fraction: number };
export type LaneProgress = {
  lowerM: number;
  upperM: number;
  targetM: number;
  resolve: (anchor: LaneGeometryAnchor) => number | null;
};

export function lanePreparationSpeech(
  bundle: MemberGuidanceBundle,
  guide: MemberGuide,
  geometryIndex: number,
  items: readonly ConfirmedLanePreparation[],
  progress?: LaneProgress,
): string | null {
  // Kakao's documented guide types. Do not infer a turn from guidance text.
  const turn =
    guide.type === 1
      ? "좌회전"
      : guide.type === 2
        ? "우회전"
        : guide.type === 3
          ? "유턴"
          : null;
  if (!turn) return null;
  const matches = items.filter(
    (item) =>
      item.searchId === bundle.search_id &&
      item.routeId === bundle.route_id &&
      item.routeVersion === bundle.route_version &&
      item.guideId === guide.guide_id,
  );
  // Ambiguous or malformed evidence must not produce a lane instruction.
  if (matches.length !== 1) return null;
  const item = matches[0];
  if (
    !Number.isSafeInteger(geometryIndex) ||
    geometryIndex < 0 ||
    geometryIndex >= guide.geometry_index ||
    !Number.isSafeInteger(item.preparationStartIndex) ||
    !Number.isSafeInteger(item.laneStartIndex) ||
    item.preparationStartIndex < 0 ||
    item.preparationStartIndex > guide.geometry_index ||
    item.laneStartIndex < 0 ||
    item.laneStartIndex > guide.geometry_index ||
    (item.window === undefined && geometryIndex < item.preparationStartIndex) ||
    typeof item.targetName !== "string" ||
    !item.targetName.trim() ||
    item.targetName.length > 80 ||
    /[\u0000-\u001f\u007f]/.test(item.targetName) ||
    !Array.isArray(item.laneNumbers) ||
    !item.laneNumbers.length ||
    item.laneNumbers.length > 12 ||
    !item.laneNumbers.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 12)
  )
    return null;
  let futureLane = geometryIndex < item.laneStartIndex;
  if (item.window !== undefined) {
    if (!item.window || !progress) return null;
    const start = progress.resolve(item.window.start);
    const laneStart = progress.resolve(item.window.laneStart);
    const end = progress.resolve(item.window.end);
    if (
      start === null ||
      laneStart === null ||
      end === null ||
      ![
        start,
        laneStart,
        end,
        progress.lowerM,
        progress.upperM,
        progress.targetM,
      ].every(Number.isFinite) ||
      start < 0 ||
      start >= end ||
      end > progress.targetM ||
      laneStart < 0 ||
      laneStart > progress.targetM ||
      progress.lowerM > progress.upperM ||
      progress.lowerM < start ||
      progress.upperM > end ||
      progress.upperM >= progress.targetM
    )
      return null;
    futureLane = progress.lowerM < laneStart;
  }
  const timing = futureLane ? "해당 차로가 생긴 뒤, " : "";
  return `${item.targetName.trim()}에서 ${turn} 예정입니다. ${timing}${turnPreparationSpeech(guide.type)}`;
}

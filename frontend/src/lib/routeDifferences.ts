import type { RouteCandidate } from "../types/driveUp";
import { additionalTimeText } from "./format";

const maneuvers = [
  ["left_turn_count", "좌회전"],
  ["right_turn_count", "우회전"],
  ["uturn_count", "유턴"],
  ["complex_maneuvers", "복잡 안내"],
] as const;
const measured = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function timeDelta(fastest: RouteCandidate, route: RouteCandidate) {
  return measured(fastest.duration_sec) && measured(route.duration_sec)
    ? route.duration_sec - fastest.duration_sec
    : null;
}

export function budgetOverageText(
  fastest: RouteCandidate | undefined,
  route: RouteCandidate,
  allowedExtra: number | undefined,
) {
  if (!fastest || !measured(allowedExtra)) return null;
  const delta = timeDelta(fastest, route);
  if (delta === null || delta <= allowedExtra) return null;
  return `허용시간 ${additionalTimeText(Math.ceil(delta - allowedExtra))} 초과`;
}

/** Compare only measurements supplied for both candidates. */
export function routeDifferences(route: RouteCandidate, other: RouteCandidate): string[] {
  const differences: string[] = [];
  if (measured(route.duration_sec) && measured(other.duration_sec) && route.duration_sec < other.duration_sec)
    differences.push(`${additionalTimeText(Math.round(other.duration_sec - route.duration_sec))} 빠름`);
  for (const [key, label] of maneuvers) {
    const current = route[key], reference = other[key];
    if (measured(current) && measured(reference) && current < reference)
      differences.push(`${label} ${reference - current}회 적음`);
  }
  if (measured(route.toll_krw) && measured(other.toll_krw) && route.toll_krw < other.toll_krw)
    differences.push(`통행료 ${route.toll_krw.toLocaleString("ko-KR")}원`);
  if (route.traffic_comparable && other.traffic_comparable &&
      measured(route.congestion) && measured(other.congestion) && route.congestion < other.congestion)
    differences.push("혼잡도 낮음");
  if (differences.length === 0 && route.selection_basis === "comparison") {
    const seconds = timeDelta(other, route);
    if (seconds !== null) {
      differences.push(seconds === 0 ? "예상 시간 같음" : `${additionalTimeText(Math.round(seconds))} 더 걸림`);
    }
  }
  return differences;
}

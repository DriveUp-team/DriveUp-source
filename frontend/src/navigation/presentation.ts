import type { LatLng } from "../types/driveUp";
import { distanceM, bearingBetween } from "../map/vehicleMotion";

export type GuidanceStatus =
  "guiding" | "locating" | "rerouting" | "offline" | "arrived";
export const guidanceCopy: Record<
  GuidanceStatus,
  { title: string; detail: string; icon: string }
> = {
  guiding: {
    title: "선택한 경로를 따라 이동",
    detail: "다음 회전 안내는 연결 준비 중입니다.",
    icon: "↑",
  },
  locating: {
    title: "위치를 확인하고 있어요",
    detail: "위치가 확인되면 안내를 이어갑니다.",
    icon: "◎",
  },
  rerouting: {
    title: "경로를 다시 찾고 있어요",
    detail: "새 경로가 준비되면 알려드립니다.",
    icon: "↻",
  },
  offline: {
    title: "연결을 확인해 주세요",
    detail: "마지막 경로를 표시하고 있습니다.",
    icon: "!",
  },
  arrived: {
    title: "재생 경로 끝에 도착했어요",
    detail: "안내 종료를 누르면 주행 결과를 확인할 수 있어요.",
    icon: "✓",
  },
};

/** A visual replay along the supplied geometry, not GPS or a navigation controller. */
export function routeSample(points: LatLng[], progress: number) {
  if (points.length < 2) return null;
  const lengths = points
    .slice(1)
    .map((point, i) => distanceM(points[i], point));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  const fraction = Number.isFinite(progress)
    ? Math.max(0, Math.min(1, progress))
    : 0;
  let remaining = fraction * total;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] <= 0) continue;
    if (remaining <= lengths[i] || i === lengths.length - 1) {
      const t = Math.min(1, remaining / lengths[i]);
      return {
        latitude:
          points[i].latitude +
          (points[i + 1].latitude - points[i].latitude) * t,
        longitude:
          points[i].longitude +
          (points[i + 1].longitude - points[i].longitude) * t,
        heading: bearingBetween(points[i], points[i + 1]),
      };
    }
    remaining -= lengths[i];
  }
  const last = points.length - 1;
  return {
    ...points[last],
    heading: bearingBetween(points[last - 1], points[last]),
  };
}

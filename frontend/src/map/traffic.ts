import type { TrafficSegment } from "../types/driveUp";

export const trafficColors = {
  clear: "#16833D",
  slow: "#E4AC14",
  heavy: "#D43A38",
  unknown: "#68778A",
};

export const guidanceTrafficColors = { ...trafficColors, unknown: "#2455AF" };

export function parseTrafficSegments(
  value: unknown,
  vertexCount: number,
): TrafficSegment[] | undefined {
  if (!Array.isArray(value) || value.length > Math.max(0, vertexCount - 1))
    return undefined;
  const segments: TrafficSegment[] = [];
  let previousEnd = 0;
  for (const segment of value) {
    if (!segment || typeof segment !== "object") return undefined;
    const { start_index, end_index, level } = segment;
    if (
      !Number.isSafeInteger(start_index) ||
      !Number.isSafeInteger(end_index) ||
      start_index < previousEnd ||
      end_index <= start_index ||
      end_index >= vertexCount ||
      (level !== "clear" && level !== "slow" && level !== "heavy")
    )
      return undefined;
    segments.push({ start_index, end_index, level });
    previousEnd = end_index;
  }
  return segments;
}

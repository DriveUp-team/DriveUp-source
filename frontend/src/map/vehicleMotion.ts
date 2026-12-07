import type { LatLng } from "../types/driveUp";

/** Presentation input only. The real location provider remains a separate module. */
export type VehicleFix = LatLng & {
  timestamp: number;
  accuracyM: number;
  speedMps?: number | null;
  bearingDeg?: number | null;
  source: "LIVE" | "REPLAY";
};
export type VehiclePose = VehicleFix & {
  bearingDeg: number;
  rotationDeg: number;
  headingKnown: boolean;
};
export const normalizeHeading = (degrees: number) =>
  ((degrees % 360) + 360) % 360;

/** Keep an unwrapped angle: 359° -> 1° becomes 361°, not a full reverse spin. */
export function shortestRotation(previous: number, target: number) {
  return (
    previous +
    ((normalizeHeading(target) - normalizeHeading(previous) + 540) % 360) -
    180
  );
}

export function distanceM(a: LatLng, b: LatLng) {
  const radians = Math.PI / 180;
  const lat = ((b.latitude - a.latitude) * radians) / 2;
  const lon = ((b.longitude - a.longitude) * radians) / 2;
  const h =
    Math.sin(lat) ** 2 +
    Math.cos(a.latitude * radians) *
      Math.cos(b.latitude * radians) *
      Math.sin(lon) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function bearingBetween(a: LatLng, b: LatLng) {
  const r = Math.PI / 180;
  const lon = (b.longitude - a.longitude) * r;
  return normalizeHeading(
    Math.atan2(
      Math.sin(lon) * Math.cos(b.latitude * r),
      Math.cos(a.latitude * r) * Math.sin(b.latitude * r) -
        Math.sin(a.latitude * r) * Math.cos(b.latitude * r) * Math.cos(lon),
    ) / r,
  );
}

/** Preview UI quality gates, not calibrated navigation or arrival criteria. */
export function nextVehiclePose(
  previous: VehiclePose | null,
  fix: VehicleFix,
  now: number,
) {
  if (
    ![fix.latitude, fix.longitude, fix.timestamp, fix.accuracyM, now].every(
      Number.isFinite,
    ) ||
    Math.abs(fix.latitude) > 90 ||
    Math.abs(fix.longitude) > 180 ||
    fix.accuracyM < 0 ||
    fix.accuracyM > 30 ||
    now - fix.timestamp > 5000 ||
    fix.timestamp > now + 1000 ||
    (previous && fix.timestamp <= previous.timestamp)
  )
    return null;
  let heading = previous?.bearingDeg ?? 0;
  let headingKnown = previous?.headingKnown ?? false;
  const moving = fix.speedMps == null || fix.speedMps >= 0.8;
  if (
    moving &&
    typeof fix.bearingDeg === "number" &&
    Number.isFinite(fix.bearingDeg)
  ) {
    heading = normalizeHeading(fix.bearingDeg);
    headingKnown = true;
  } else if (moving && previous && distanceM(previous, fix) >= 4) {
    heading = bearingBetween(previous, fix);
    headingKnown = true;
  }
  return {
    ...fix,
    bearingDeg: heading,
    headingKnown,
    rotationDeg: shortestRotation(previous?.rotationDeg ?? heading, heading),
  } satisfies VehiclePose;
}

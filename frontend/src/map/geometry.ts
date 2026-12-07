import type { LatLng, RouteCandidate } from "../types/driveUp";

export const MAX_ROUTE_POINTS = 40_000;

export function validPoint(point: unknown): point is LatLng {
  if (!point || typeof point !== "object") return false;
  const p = point as LatLng;
  return (
    Number.isFinite(p.latitude) &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.latitude) <= 90 &&
    Math.abs(p.longitude) <= 180
  );
}

/** Reject the whole invalid geometry: filtering could invent a connecting road. */
export function validGeometry(value: unknown): value is LatLng[] {
  return (
    Array.isArray(value) &&
    value.length > 1 &&
    value.every(validPoint) &&
    value.some(
      (p) =>
        p.latitude !== value[0].latitude || p.longitude !== value[0].longitude,
    )
  );
}

export function drawableRoutes(routes: RouteCandidate[], source?: string) {
  return source === "REPLAY" || source === "REAL"
    ? routes.filter((route) => validGeometry(route.geometry))
    : [];
}

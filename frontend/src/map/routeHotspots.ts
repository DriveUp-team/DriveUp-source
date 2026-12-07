import type { LatLng, RouteCandidate } from "../types/driveUp";
import type { MapViewProps } from "./types";

type HotspotPin = { name: string; point: LatLng };

export function mapHotspotPins(routes: RouteCandidate[], props: Pick<MapViewProps,
  "showAccidentHotspots" | "navigation" | "source" | "showAllRoutes" | "selectedRouteId"
>) {
  const pins = new Map<string, HotspotPin[]>();
  if (!props.showAccidentHotspots || props.navigation || props.source !== "REAL" ||
      (!props.showAllRoutes && !props.selectedRouteId)) return pins;
  const positions = new Set<string>();
  for (const route of routes) {
    if (!props.showAllRoutes && route.id !== props.selectedRouteId) continue;
    const visible: HotspotPin[] = [];
    for (const { name, point } of route.accident_hotspots?.items ?? []) {
      if (!point) continue;
      const key = `${point.latitude.toFixed(6)}/${point.longitude.toFixed(6)}`;
      if (positions.has(key)) continue;
      positions.add(key);
      visible.push({ name, point });
    }
    pins.set(route.id, visible);
  }
  return pins;
}

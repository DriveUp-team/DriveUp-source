import type { MapViewProps } from "./types";
import { drawableRoutes, MAX_ROUTE_POINTS, validPoint } from "./geometry";
import { routePresentation } from "./routePresentation";
import { mapIncidentPins } from "./routeIncidents";
import { mapHotspotPins } from "./routeHotspots";

export function nativeRoutePayload(
  props: MapViewProps,
  owner: string,
  revision: number,
) {
  const drawn = drawableRoutes(props.routes, props.source);
  const incidentPins =
    props.comparison && !props.navigation && props.source === "REAL"
      ? mapIncidentPins(
          drawn,
          props.showAllRoutes ? null : props.selectedRouteId,
        )
      : [];
  const hotspotPins = mapHotspotPins(drawn, props);
  const routes = drawn.map(({ id, geometry, traffic_segments }) => {
    const hotspots = hotspotPins.get(id)?.map(({ point }) => point);
    return {
      id,
      geometry,
      ...(props.comparison
        ? { presentation: routePresentation(props.routes, id) }
        : {}),
      ...(incidentPins.some((pin) => pin.routeId === id)
        ? {
            incidents: incidentPins
              .filter((pin) => pin.routeId === id)
              .map(({ event }) => ({
                kind: event.kind,
                point: { latitude: event.latitude, longitude: event.longitude },
              })),
          }
        : {}),
      ...(hotspots?.length ? { hotspots } : {}),
      ...(props.source === "REAL" &&
      !props.showAllRoutes &&
      id === props.selectedRouteId &&
      traffic_segments !== undefined
        ? { traffic_segments }
        : {}),
    };
  });
  if (
    routes.length > 8 ||
    routes.some((r) => r.geometry!.length > MAX_ROUTE_POINTS) ||
    routes.reduce((n, r) => n + r.geometry!.length, 0) > 80000
  )
    throw new Error("지도 경로 크기 제한을 초과했어요.");
  const id = (value?: string | null) =>
    routes.some((r) => r.id === value) ? value : null;
  const point = (value: unknown) =>
    validPoint(value)
      ? { latitude: value.latitude, longitude: value.longitude }
      : null;
  // A guidance map uses the live position marker. Do not mount a second arrow at the departure.
  const origin = props.navigation ? null : props.origin;
  const deviceOrigin =
    origin?.id.startsWith("android-current-location-") === true;
  const homeLocation =
    props.homeLocation === true && deviceOrigin && point(origin) !== null;
  const payload = {
    owner,
    revision,
    ...(props.nativeVersion !== undefined
      ? { guidanceVersion: props.nativeVersion }
      : {}),
    ...(props.comparison ? { comparison: true } : {}),
    ...(props.comparison && props.onSelectRoute ? { selectable: true } : {}),
    ...(props.onlySelectedRoute ? { onlySelectedRoute: true } : {}),
    ...(props.showAllRoutes ? { showAllRoutes: true } : {}),
    ...(homeLocation ? { homeLocation: true } : {}),
    ...(props.focusDestination && point(props.destination)
      ? { focusDestination: true }
      : {}),
    ...((props.comparison || homeLocation) && deviceOrigin
      ? { originFromDevice: true }
      : {}),
    ...((props.comparison || homeLocation) &&
    origin?.deviceHeading !== undefined
      ? { originHeading: origin.deviceHeading }
      : {}),
    source: props.source ?? "",
    origin: point(origin),
    destination: point(props.destination),
    routes,
    fastestRouteId: id(props.fastestRouteId),
    recommendedRouteId: null, // Kept for compatibility with older Android bridges.
    selectedRouteId: id(props.selectedRouteId),
  };
  if (
    new TextEncoder().encode(JSON.stringify(payload)).length >
    8 * 1024 * 1024
  )
    throw new Error("지도 메시지가 너무 커요.");
  return payload;
}

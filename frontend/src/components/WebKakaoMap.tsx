import { useEffect, useMemo, useRef, useState } from "react";
import type { MapViewProps } from "../map/types";
import { createCurrentLocationMarker } from "../map/currentLocationMarker";
import { advanceCameraHeading } from "../navigation/cameraFollow";
import { distanceM, shortestRotation } from "../map/vehicleMotion";
import type { LatLng } from "../types/driveUp";
import { drawableRoutes, validPoint } from "../map/geometry";
import { guidanceTrafficColors, trafficColors } from "../map/traffic";
import { routePresentation } from "../map/routePresentation";
import { incidentGlyphs, incidentName, mapIncidentPins } from "../map/routeIncidents";
import { destinationPin, destinationPinAnchor, destinationPinColor, finishCenterY, finishChecks, finishFlag, finishPole, startArrow, startHeading } from "../map/endpointMarkers";
import { mapHotspotPins } from "../map/routeHotspots";
import MapTrafficLegend from "./MapTrafficLegend";
import { LoadingStatus } from "./ui";
import {
  loadKakaoMaps,
  type KakaoMaps,
  type KakaoMap,
  type Overlay,
} from "../map/kakaoSdk";

function mapEndpoint(
  title: "출발" | "도착", heading: number, color: string, size = 44,
  routeEndpoint = false, markerScale = 1,
) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  const pin = routeEndpoint && title === "도착";
  icon.setAttribute("viewBox", pin ? "-12 -13 24 28" : "-12 -12 24 24");
  icon.setAttribute("width", String((routeEndpoint ? (pin ? 36 : 34) : size) * markerScale));
  icon.setAttribute("height", String((routeEndpoint ? (pin ? 42 : 34) : size) * markerScale));
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", title);
  icon.style.pointerEvents = "none";
  const addPath = (data: string, fill: string, stroke: string, width: string) => {
    const shape = document.createElementNS(ns, "path");
    for (const [key, value] of Object.entries({ d: data, fill, stroke, "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round" }))
      shape.setAttribute(key, value);
    icon.append(shape);
    return shape;
  };
  if (routeEndpoint && title === "출발") {
    const disc = document.createElementNS(ns, "circle");
    disc.setAttribute("r", "10.6");
    disc.setAttribute("class", "route-departure-disc");
    icon.append(disc);
  }
  if (title === "출발") {
    const transform = `rotate(${heading})${routeEndpoint ? " scale(.74)" : ""}`;
    addPath(startArrow, color, "#202733", "1.3").setAttribute("transform", transform);
  } else {
    if (pin) {
      addPath(destinationPin, destinationPinColor, "white", "1.35")
        .setAttribute("class", "route-destination-pin");
    }
    const flag = document.createElementNS(ns, "g");
    if (pin) flag.setAttribute("transform", "translate(-3.6 -.5) scale(.72)");
    const pole = addPath(finishPole, "none", pin ? "white" : "#202733", "2");
    const cloth = document.createElementNS(ns, "g");
    cloth.setAttribute("class", "route-finish-cloth");
    cloth.append(
      addPath(finishFlag, "white", pin ? "white" : "#202733", pin ? ".6" : "1.2"),
      addPath(finishChecks, pin ? destinationPinColor : "#202733", "none", "0"),
    );
    flag.append(pole, cloth);
    icon.append(flag);
    if (pin) return icon;
    const point = document.createElementNS(ns, "circle");
    point.setAttribute("cy", String(finishCenterY));
    point.setAttribute("r", "3.2");
    point.setAttribute("fill", "#202733");
    point.setAttribute("stroke", "white");
    point.setAttribute("stroke-width", "1.25");
    icon.append(point);
  }
  return icon;
}

function hotspotPin(title: string, color: string) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("class", "route-hotspot-pin");
  icon.setAttribute("viewBox", "-12 -13 24 28");
  icon.setAttribute("width", "56");
  icon.setAttribute("height", "66");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", title);
  icon.style.color = color;
  const pin = document.createElementNS(ns, "path");
  pin.setAttribute("d", destinationPin);
  pin.setAttribute("fill", "white");
  pin.setAttribute("stroke", "currentColor");
  pin.setAttribute("stroke-width", "1.25");
  const mark = document.createElementNS(ns, "path");
  mark.setAttribute("d", "M0 -7v5 M0 2h.01");
  mark.setAttribute("stroke", "currentColor");
  mark.setAttribute("stroke-width", "2.4");
  mark.setAttribute("stroke-linecap", "round");
  icon.append(pin, mark);
  return icon;
}

export default function WebKakaoMap({
  origin,
  homeLocation,
  focusDestination,
  destination,
  routes,
  navigation,
  night,
  comparison,
  onlySelectedRoute,
  showAllRoutes,
  showAccidentHotspots,
  selectedRouteId,
  fastestRouteId,
  source,
  onSelectRoute,
  livePosition,
  liveHeading,
  livePath,
  liveObservedAt,
  upcomingTurn,
  lastKnownPosition = false,
}: MapViewProps & {
  livePosition?: LatLng;
  liveHeading?: number;
  liveObservedAt?: number;
  livePath?: { progressM: number; observedAt: number; pointAt: (progressM: number) => LatLng };
  upcomingTurn?: LatLng;
  lastKnownPosition?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const active = useRef<{ sdk: KakaoMaps; map: KakaoMap } | null>(null);
  const fit = useRef<() => void>(() => {});
  const hasFollowed = useRef(false);
  const homeFitted = useRef(false);
  const initialView = useRef({ navigation, anchor: livePosition ?? origin });
  initialView.current = { navigation, anchor: livePosition ?? origin };
  const focusedDestination = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [tiles, setTiles] = useState(false);
  const [error, setError] = useState("");
  const [showLeft, setShowLeft] = useState(false);
  const [turnStatus, setTurnStatus] = useState("");
  const drawn = useMemo(() => drawableRoutes(routes, source), [routes, source]);
  const cameraContext = useRef({ comparison, origin, destination, drawn, selectedRouteId, onlySelectedRoute });
  const reference = drawn.find(
    (r) => r.id === (selectedRouteId ?? fastestRouteId),
  );

  useEffect(() => {
    setTurnStatus("");
    if (
      !showLeft ||
      source !== "REPLAY" ||
      !ready ||
      !active.current ||
      !reference
    )
      return;
    const controller = new AbortController();
    const overlays: Overlay[] = [];
    const { sdk, map } = active.current;
    fetch(
      `/api/v1/replay/maneuvers?route_id=${encodeURIComponent(reference.id)}`,
      { signal: controller.signal },
    )
      .then(async (response) => {
        if (!response.ok) throw Error("unavailable");
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (
          data.route_id !== reference.id ||
          data.mode !== "REPLAY" ||
          data.basis !== "provider_guide_type_1" ||
          data.count !== reference.left_turn_count ||
          typeof data.count !== "number" ||
          !Array.isArray(data.points) ||
          !sdk.CustomOverlay
        )
          throw Error("mismatch");
        if (
          !data.points.every(
            (p: { number: number }) =>
              validPoint(p) &&
              Number.isInteger(p.number) &&
              p.number > 0 &&
              p.number <= data.count,
          )
        )
          throw Error("invalid point");
        for (const point of data.points) {
          const content = document.createElement("span");
          content.className =
            "rounded-pill border border-white bg-route px-2 py-1 text-[13px] font-semibold text-white shadow";
          content.textContent = `↰ ${point.number}`;
          content.setAttribute("aria-label", `좌회전 안내 ${point.number}`);
          overlays.push(
            new sdk.CustomOverlay({
              map,
              position: new sdk.LatLng(point.latitude, point.longitude),
              content,
              zIndex: 20,
              yAnchor: 1.3,
            }),
          );
        }
        setTurnStatus(
          `좌회전 안내 ${data.count}회 · ${data.points.length}곳 표시${data.missing_positions ? " · 일부 위치 정보 없음" : ""}`,
        );
      })
      .catch(() => {
        overlays.forEach((o) => o.setMap(null));
        if (!controller.signal.aborted)
          setTurnStatus("좌회전 안내 위치를 확인하지 못했어요.");
      });
    return () => {
      controller.abort();
      overlays.forEach((o) => o.setMap(null));
    };
  }, [showLeft, source, ready, reference]);

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    let disposed = false,
      started = false,
      frame = 0,
      fitTimeout = 0;
    let cleanup = () => {};
    const measure = () => {
      if (disposed || !node.clientWidth || !node.clientHeight) return;
      if (started) {
        active.current?.map.relayout();
        const camera = cameraContext.current;
        clearTimeout(fitTimeout);
        if (!hasFollowed.current && !focusedDestination.current &&
          (!camera.comparison || (!camera.selectedRouteId && !camera.onlySelectedRoute))) {
          fitTimeout = window.setTimeout(() => {
            const current = cameraContext.current;
            if (!hasFollowed.current && !focusedDestination.current &&
              (!current.comparison || (!current.selectedRouteId && !current.onlySelectedRoute)))
              fit.current();
          }, 150);
        }
        return;
      }
      started = true;
      loadKakaoMaps()
        .then((sdk) => {
          if (disposed) return;
          const view = initialView.current;
          const start = view.navigation ? view.anchor : null;
          const map = new sdk.Map(node, {
            center: validPoint(start) ? new sdk.LatLng(start.latitude, start.longitude) : new sdk.LatLng(37.5665, 126.978),
            level: view.navigation ? 4 : 5,
          });
          active.current = { sdk, map };
          const tileTimeout = window.setTimeout(() => {
            if (!disposed)
              setError(
                "지도 타일을 확인하지 못했어요. 네트워크와 카카오 지도 사용 설정을 확인해 주세요.",
              );
          }, 15000);
          const loaded = () => {
            clearTimeout(tileTimeout);
            if (!disposed) {
              setTiles(true);
              setError("");
            }
          };
          sdk.event.addListener(map, "tilesloaded", loaded);
          cleanup = () => {
            clearTimeout(tileTimeout);
            sdk.event.removeListener(map, "tilesloaded", loaded);
            active.current = null;
          };
          setReady(true);
        })
        .catch((reason) => {
          if (!disposed)
            setError(
              reason instanceof Error && reason.message.startsWith("웹 지도")
                ? reason.message
                : "카카오 지도를 불러오지 못했어요. JavaScript 키·등록 도메인·지도 사용 설정과 네트워크를 확인해 주세요.",
            );
        });
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(node);
    measure();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      clearTimeout(fitTimeout);
      observer.disconnect();
      cleanup();
    };
  }, []);

  useEffect(() => {
    if (!ready || !active.current) return;
    const { sdk, map } = active.current;
    const overlays: Overlay[] = [];
    const listeners: Array<{ line: Overlay; click: () => void }> = [];
    const focus = comparison && !showAllRoutes ? selectedRouteId : null;
    const start = startHeading(origin, destination, reference);
    const startColor = focus ? routePresentation(routes, focus).color : "#FFD23F";
    for (const [place, title] of [
      [origin, "출발"],
      [destination, "도착"],
    ] as const) {
      if ((navigation && title === "출발") || !validPoint(place)) continue;
      const position = new sdk.LatLng(place.latitude, place.longitude);
      const current = title === "출발" && homeLocation;
      if (sdk.CustomOverlay) {
        const focusedDestination = title === "도착" && Boolean(focusDestination);
        const content = current
          ? createCurrentLocationMarker({ heading: origin?.deviceHeading })
          : mapEndpoint(title, start, startColor, 44, comparison || focusedDestination,
              comparison || navigation || focusedDestination ? 2 : 1);
        overlays.push(new sdk.CustomOverlay({
          map, position, content, zIndex: comparison && title === "도착" ? 36 : 30,
          yAnchor: title === "도착"
            ? (comparison || focusDestination ? destinationPinAnchor : (12 + finishCenterY) / 24)
            : 0.5,
        }));
      } else overlays.push(new sdk.Marker({ map, position, title: current ? "현재 위치" : title }));
    }
    if (source === "REAL" && comparison && !navigation && sdk.CustomOverlay) {
      for (const { event } of mapIncidentPins(drawn, focus)) {
        const pin = document.createElement("span");
        const label = incidentName(event.kind);
        pin.className = "route-event-pin";
        pin.dataset.kind = event.kind;
        pin.setAttribute("role", "img");
        pin.setAttribute("aria-label", [label, event.road, event.restriction].filter(Boolean).join(" · "));
        const ns = "http://www.w3.org/2000/svg";
        const icon = document.createElementNS(ns, "svg");
        icon.setAttribute("viewBox", "0 0 28 32");
        icon.setAttribute("aria-hidden", "true");
        const outline = document.createElementNS(ns, "path");
        outline.setAttribute("class", "route-event-pin-outline");
        outline.setAttribute("d", "M14 31 6 22a12 12 0 1 1 16 0z");
        const glyph = document.createElementNS(ns, "path");
        glyph.setAttribute("d", incidentGlyphs[event.kind]);
        glyph.setAttribute("transform", "translate(4 3) scale(.83)");
        icon.append(outline, glyph);
        pin.append(icon);
        overlays.push(new sdk.CustomOverlay({ map, content: pin, zIndex: 34,
          position: new sdk.LatLng(event.latitude, event.longitude), yAnchor: 1 }));
      }
    }
    if (sdk.CustomOverlay) {
      const hotspotPins = mapHotspotPins(drawn, {
        showAccidentHotspots, showAllRoutes, selectedRouteId, navigation, source,
      });
      for (const [routeId, pins] of hotspotPins) {
        const { letter, color } = routePresentation(routes, routeId);
        for (const { name, point } of pins) {
          overlays.push(new sdk.CustomOverlay({
            map,
            position: new sdk.LatLng(point.latitude, point.longitude),
            content: hotspotPin(`사고 다발 구간 · 후보 ${letter} · ${name}`, color),
            zIndex: 32,
            yAnchor: destinationPinAnchor,
          }));
        }
      }
    }
    for (const [index, route] of drawn.entries()) {
      if (onlySelectedRoute && selectedRouteId && route.id !== selectedRouteId)
        continue;
      const identity = comparison ? routePresentation(routes, route.id) : null;
      const selected = !showAllRoutes && route.id === selectedRouteId;
      const dimmed = focus !== null && focus !== route.id;
      const guidanceRoute = navigation && selected;
      const colors = guidanceRoute ? guidanceTrafficColors : trafficColors;
      const traffic =
        source === "REAL" && selected ? route.traffic_segments : undefined;
      const fastest = route.id === fastestRouteId;
      const path = route.geometry!.map(
        (p) => new sdk.LatLng(p.latitude, p.longitude),
      );
      // White edge and distinct strokes stay on the exact same provider geometry.
      const edge = new sdk.Polyline({
        map,
        path,
        strokeWeight: guidanceRoute ? 24 : comparison ? (dimmed ? 5 : 10) : selected ? 12 : 9,
        strokeColor: "#ffffff",
        strokeOpacity: dimmed ? 0.55 : 0.95,
        strokeStyle: "solid",
        zIndex: selected ? 9 : 1,
      });
      const trafficWidth = guidanceRoute ? 16 : comparison ? 6 : 8;
      const line = new sdk.Polyline({
        map,
        path,
        strokeWeight: comparison ? (dimmed ? 3 : 8) : selected
          ? trafficWidth
          : 4,
        strokeColor:
          identity?.color ??
          (selected
            ? traffic
              ? colors.unknown
              : guidanceTrafficColors.unknown
            : fastest
              ? "#566778"
              : ["#8e9daa", "#8598bd", "#677fa5"][index % 3]),
        strokeOpacity: dimmed ? 0.38 : 1,
        strokeStyle:
          !identity && !selected && !fastest
            ? "shortdash"
            : "solid",
        zIndex: selected ? 10 : 2,
      });
      const unknownTraffic =
        identity && traffic
          ? new sdk.Polyline({
              map,
              path,
              strokeWeight: trafficWidth,
              strokeColor: colors.unknown,
              strokeOpacity: 1,
              strokeStyle: "solid",
              zIndex: 11,
            })
          : null;
      const trafficLines =
        traffic?.map(
          ({ start_index, end_index, level }) =>
            new sdk.Polyline({
              map,
              path: path.slice(start_index, end_index + 1),
              strokeWeight: trafficWidth,
              strokeColor: colors[level],
              strokeOpacity: 1,
              strokeStyle: "solid",
              zIndex: 11,
            }),
        ) ?? [];
      const routeOverlays = [
        edge,
        line,
        ...(unknownTraffic ? [unknownTraffic] : []),
        ...trafficLines,
      ];
      overlays.push(...routeOverlays);
      if (onSelectRoute)
        for (const target of routeOverlays) {
          const click = () => onSelectRoute(route.id);
          sdk.event.addListener(target, "click", click);
          listeners.push({ line: target, click });
        }
    }
    const selectedRoute = drawn.find((route) => route.id === selectedRouteId);
    const fitRoutes = (onlySelected: boolean) => {
      const bounds = new sdk.LatLngBounds();
      for (const place of [origin, destination])
        if (validPoint(place))
          bounds.extend(new sdk.LatLng(place.latitude, place.longitude));
      for (const route of onlySelected && selectedRoute
        ? [selectedRoute]
        : drawn)
        for (const point of route.geometry!)
          bounds.extend(new sdk.LatLng(point.latitude, point.longitude));
      const canvas = container.current;
      const height = canvas?.clientHeight ?? 0;
      const sheet = canvas?.closest(".screen-compare")?.querySelector(":scope > aside");
      const covered = canvas && sheet && window.matchMedia("(max-width: 1023px)").matches
        ? Math.max(0, Math.min(height - 64, canvas.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top))
        : 0;
      const visibleHeight = height - covered;
      if (!bounds.isEmpty())
        map.setBounds(
          bounds,
          comparison ? Math.min(88, visibleHeight * 0.34) : 70,
          65,
          comparison ? covered + Math.min(48, visibleHeight * 0.23) : 55,
          35,
        );
    };
    const target = focusDestination && validPoint(destination) ? destination : null;
    const focusTarget = () => {
      if (!target) return;
      map.setLevel(4);
      map.setCenter(new sdk.LatLng(target.latitude, target.longitude));
    };
    fit.current = () => {
      if (navigation) return;
      if (target) focusTarget();
      else fitRoutes(false);
    };
    const previous = cameraContext.current;
    cameraContext.current = { comparison, origin, destination, drawn, selectedRouteId, onlySelectedRoute };
    const keepView = comparison && previous.comparison && previous.origin === origin &&
      previous.destination === destination && previous.drawn === drawn &&
      (selectedRouteId || (previous.onlySelectedRoute && onlySelectedRoute));
    const targetKey = target ? [target.latitude, target.longitude].join("/") : null;
    const preserveHomeCamera = homeLocation && homeFitted.current && previous.destination === destination;
    if (target && focusedDestination.current !== targetKey) {
      map.relayout();
      focusTarget();
    } else if (!target && !keepView && !preserveHomeCamera && !navigation) {
      map.relayout();
      if (homeLocation && origin && !destination)
        map.setCenter(new sdk.LatLng(origin.latitude, origin.longitude));
      else fitRoutes(!comparison);
    }
    focusedDestination.current = targetKey;
    homeFitted.current = Boolean(homeLocation && origin);
    return () => {
      listeners.forEach(({ line, click }) =>
        sdk.event.removeListener(line, "click", click),
      );
      overlays.forEach((overlay) => overlay.setMap(null));
      fit.current = () => {};
    };
  }, [
    ready,
    navigation,
    homeLocation,
    focusDestination,
    origin,
    destination,
    drawn,
    routes,
    comparison,
    onlySelectedRoute,
    showAllRoutes,
    showAccidentHotspots,
    source,
    selectedRouteId,
    reference,
    fastestRouteId,
    onSelectRoute,
  ]);

  useEffect(() => {
    if (!navigation || !ready || !active.current || !validPoint(upcomingTurn)) return;
    const { map, sdk } = active.current;
    if (!sdk.CustomOverlay) return;
    const marker = document.createElement("span");
    marker.setAttribute("role", "img");
    marker.setAttribute("aria-label", "다음 교차로");
    Object.assign(marker.style, {
      display: "block", width: "17px", height: "17px", boxSizing: "border-box",
      borderRadius: "50%", border: "3px solid white", backgroundColor: "#2455af",
      boxShadow: "0 0 0 1.5px #1d417d", pointerEvents: "none",
    });
    const overlay = new sdk.CustomOverlay({
      map, content: marker, position: new sdk.LatLng(upcomingTurn.latitude, upcomingTurn.longitude),
      zIndex: 22, yAnchor: .5,
    });
    return () => overlay.setMap(null);
  }, [ready, navigation, upcomingTurn]);

  useEffect(() => {
    if (!ready || !navigation || !night || !active.current) return;
    const { map, sdk } = active.current;
    if (!sdk.Tileset || !sdk.MapTypeId || !map.addOverlayMapTypeId) return;
    if (sdk.MapTypeId.DRIVEUP_NIGHT == null) {
      sdk.Tileset.add("DRIVEUP_NIGHT", new sdk.Tileset({
        width: 256, height: 256,
        getTile: () => {
          const tile = document.createElement("div");
          tile.className = "guidance-night-tile";
          tile.setAttribute("aria-hidden", "true");
          return tile;
        },
      }));
    }
    const id = sdk.MapTypeId.DRIVEUP_NIGHT;
    map.addOverlayMapTypeId(id);
    return () => map.removeOverlayMapTypeId?.(id);
  }, [ready, navigation, night]);

  const liveMarker = useRef<{ overlay: Overlay; arrow: SVGSVGElement } | null>(null);
  const previousPath = useRef<typeof livePath>(undefined);
  const previousFixAt = useRef<number | undefined>(undefined);
  const displayedPoint = useRef<LatLng | undefined>(undefined);
  const displayedProgress = useRef(0);
  const displayedHeading = useRef<number | null>(null);
  useEffect(() => () => {
    liveMarker.current?.overlay.setMap(null);
    liveMarker.current = null;
    previousPath.current = undefined;
    previousFixAt.current = undefined;
    displayedPoint.current = undefined;
    displayedHeading.current = null;
    hasFollowed.current = false;
  }, [ready, navigation]);

  useEffect(() => {
    if (!ready || !active.current) return;
    if (!validPoint(livePosition)) {
      liveMarker.current?.overlay.setMap(null);
      liveMarker.current = null;
      previousPath.current = undefined;
      previousFixAt.current = undefined;
      displayedPoint.current = undefined;
      displayedHeading.current = null;
      return;
    }
    const { map, sdk } = active.current;
    const target = livePosition;
    const color = lastKnownPosition ? "#9DA7B2" : "#FFD23F";
    if (!liveMarker.current || !liveMarker.current.overlay.setPosition) {
      liveMarker.current?.overlay.setMap(null);
      const arrow = mapEndpoint("출발", liveHeading ?? 0, color, 88);
      const position = new sdk.LatLng(target.latitude, target.longitude);
      const overlay = sdk.CustomOverlay
        ? new sdk.CustomOverlay({ map, position, content: arrow, yAnchor: 0.5, zIndex: 30 })
        : new sdk.Marker({ map, position, title: "현재 위치" });
      liveMarker.current = { overlay, arrow };
    }
    const { overlay, arrow } = liveMarker.current;
    arrow.setAttribute("aria-label", lastKnownPosition ? "마지막 확인 위치" : "현재 위치");
    const path = arrow.querySelector("path");
    path?.setAttribute("fill", color);
    if (!lastKnownPosition && !hasFollowed.current) {
      hasFollowed.current = true;
      map.setLevel(4);
    }
    const began = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const previous = previousPath.current;
    previousPath.current = livePath;
    const observedAt = liveObservedAt ?? livePath?.observedAt;
    const interval = observedAt !== undefined && previousFixAt.current !== undefined ? observedAt - previousFixAt.current : 0;
    previousFixAt.current = observedAt;
    const fromPoint = displayedPoint.current;
    const samePath = Boolean(previous && livePath && previous.pointAt === livePath.pointAt);
    // Raw GPS can move while a route is pending. Animate only nearby observed points.
    const nearbyFix = fromPoint && distanceM(fromPoint, target) <= Math.max(30, 80 * interval / 1000);
    // Each accepted fix supplies an endpoint. Never advance beyond it during a GPS gap.
    const duration = !reduced && !lastKnownPosition && (samePath || nearbyFix) &&
      interval > 0 && interval < 4000 ? Math.min(2000, Math.max(150, interval)) : 0;
    const fromProgress = displayedProgress.current;
    const targetHeading = liveHeading ?? displayedHeading.current ?? 0;
    let heading = displayedHeading.current ?? targetHeading;
    let lastFrame = began;
    let frame = 0;
    function draw(now: number) {
      const fraction = duration ? Math.min(1, (now - began) / duration) : 1;
      const progress = livePath ? fromProgress + (livePath.progressM - fromProgress) * fraction : 0;
      if (fraction < 1 || displayedPoint.current !== target || now === began) {
        let point = target;
        if (fraction < 1 && livePath && samePath) point = livePath.pointAt(progress);
        else if (fraction < 1 && fromPoint) point = {
          latitude: fromPoint.latitude + (target.latitude - fromPoint.latitude) * fraction,
          longitude: fromPoint.longitude + (target.longitude - fromPoint.longitude) * fraction,
        };
        displayedPoint.current = point;
        const position = new sdk.LatLng(point.latitude, point.longitude);
        overlay.setPosition?.(position);
        if (!lastKnownPosition) map.setCenter(position);
      }
      displayedProgress.current = progress;
      heading = reduced || lastKnownPosition ? targetHeading :
        advanceCameraHeading(heading, targetHeading, (now - lastFrame) / 1000);
      displayedHeading.current = heading;
      lastFrame = now;
      path?.setAttribute("transform", `rotate(${heading})`);
      if (fraction < 1 || Math.abs(shortestRotation(heading, targetHeading) - heading) > 0.01)
        frame = requestAnimationFrame(draw);
    }
    draw(began);
    return () => cancelAnimationFrame(frame);
  }, [ready, livePosition, liveHeading, livePath, liveObservedAt, lastKnownPosition]);

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[#eff0e9]"
      style={{ pointerEvents: "auto" }}
      aria-label="카카오 도로 지도"
      data-map-state={
        error
          ? "error"
          : tiles
            ? "tiles-loaded"
            : ready
              ? "sdk-ready"
              : "loading"
      }
    >
      <section
        ref={container}
        className="web-kakao-canvas absolute inset-0 h-full w-full"
        aria-label="지도 SDK 영역"
      />
      <aside
        className="map-status absolute left-3 top-3 z-10 max-w-[calc(100%-84px)] rounded-card bg-white/95 px-3 py-2 text-[13px] text-ink"
        role={error || tiles ? "status" : undefined}
      >
        {error ||
          (tiles
            ? `카카오 지도 · ${source === "REPLAY" ? "저장된 실제 경로 · 현재 교통 아님" : "실제 도로 지도"}`
            : <LoadingStatus>카카오 지도 연결 중…</LoadingStatus>)}
        {!error && ready && routes.length > drawn.length && (
          <p>
            좌표가 없거나 유효하지 않은 후보 {routes.length - drawn.length}개는
            그리지 않았어요.
          </p>
        )}
        {showLeft && turnStatus && (
          <p className="mt-1" aria-live="polite">
            {turnStatus}
          </p>
        )}
        {!error && ready && drawn.length > 0 && (
          <div
            className="mt-1 flex flex-wrap gap-2"
            aria-label="지도 경로 선택"
          >
            {drawn.map((route, index) => (
              <button
                data-action="chip"
                key={route.id}
                type="button"
                data-map-route-id={route.id}
                aria-pressed={selectedRouteId === route.id}
                disabled={!onSelectRoute}
                onClick={() => onSelectRoute?.(route.id)}
                className="rounded-pill border border-line px-2 py-1 aria-pressed:bg-route aria-pressed:text-white"
              >
                경로 {index + 1}
                {route.id === fastestRouteId ? " · 빠른" : ""}
              </button>
            ))}
          </div>
        )}
      </aside>
      <nav
        className="absolute right-3 top-3 z-10 flex flex-col gap-2"
        role="group"
        aria-label="지도 조작"
      >
        {source === "REPLAY" && drawn.length > 0 && (
          <button
            data-action="icon"
            type="button"
            aria-label="좌회전 위치 표시"
            aria-pressed={showLeft}
            disabled={!ready}
            onClick={() => setShowLeft((v) => !v)}
            className="grid size-11 place-items-center rounded-full bg-white text-[20px] font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,.25)] aria-pressed:bg-route aria-pressed:text-white"
          >
            ↰
          </button>
        )}
        {[
          [
            "확대",
            "+",
            () => {
              const m = active.current?.map;
              if (m) m.setLevel(Math.max(1, m.getLevel() - 1));
            },
          ],
          [
            "축소",
            "−",
            () => {
              const m = active.current?.map;
              if (m) m.setLevel(Math.min(14, m.getLevel() + 1));
            },
          ],
          ["경로 전체 보기", "◎", () => fit.current()],
        ].map(([label, icon, action]) => (
          <button
            data-action="icon"
            key={String(label)}
            type="button"
            aria-label={String(label)}
            disabled={!ready}
            onClick={action as () => void}
            className="grid size-11 place-items-center rounded-full bg-white text-[20px] font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,.25)] disabled:text-muted"
          >
            {String(icon)}
          </button>
        ))}
      </nav>
      {!error && ready && !showAllRoutes && source === "REAL" &&
        reference?.id === selectedRouteId && reference?.traffic_segments !== undefined && <MapTrafficLegend navigation={navigation} />}
    </div>
  );
}

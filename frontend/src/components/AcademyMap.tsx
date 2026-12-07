import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  LngLatBounds,
  Map,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LatLng } from "../types/driveUp";
import { createCurrentLocationMarker } from "../map/currentLocationMarker";
import { LoadingStatus } from "./ui";

export type AcademyPin = {
  id: string;
  name: string;
  feeLabel: string;
  location: LatLng;
};
export type AcademyMapFocus = { point: LatLng; sequence: number };

const mapStyle = "https://tiles.openfreemap.org/styles/liberty";
const individualPinZoom = 16;
const clusterSpacing = 34;
const labelViewportMetres = 20_000;

function showsLocalArea(view: Map) {
  const { clientWidth, clientHeight } = view.getContainer();
  if (!clientWidth || !clientHeight) return false;
  const west = view.unproject([0, clientHeight / 2]);
  const east = view.unproject([clientWidth, clientHeight / 2]);
  return (
    Math.abs(east.lng - west.lng) < 180 &&
    west.distanceTo(east) <= labelViewportMetres
  );
}

function coordinates(point: LatLng): [number, number] {
  return [point.longitude, point.latitude];
}

function academyViewport(pins: readonly AcademyPin[], origin: LatLng | null) {
  const bounds = new LngLatBounds();
  pins.forEach(({ location }) => bounds.extend(coordinates(location)));
  if (origin) bounds.extend(coordinates(origin));
  return {
    bounds,
    extent: bounds.isEmpty()
      ? ""
      : JSON.stringify([bounds.toArray(), pins.length, origin]),
    options: {
      padding: { top: 30, right: 44, bottom: 42, left: 30 },
      maxZoom: pins.length <= 1 ? 13 : 14,
    },
  };
}

function groupPins(view: Map, pins: readonly AcademyPin[], useLabels: boolean) {
  const groups: { pins: AcademyPin[]; x: number; y: number }[] = [];
  const zoom = view.getZoom();
  for (const pin of pins) {
    const { x, y } = view.project(coordinates(pin.location));
    const group =
      zoom < individualPinZoom
        ? groups.find((item) =>
            useLabels
              ? Math.abs(item.x - x) < 88 && Math.abs(item.y - y) < 52
              : Math.hypot(item.x - x, item.y - y) < clusterSpacing,
          )
        : undefined;
    if (!group) {
      groups.push({ pins: [pin], x, y });
      continue;
    }
    group.pins.push(pin);
    group.x += (x - group.x) / group.pins.length;
    group.y += (y - group.y) / group.pins.length;
  }
  return groups;
}

export default function AcademyMap({
  pins,
  origin,
  location,
  focus,
  selected,
  onSelect,
  onCalloutsChange,
}: {
  pins: readonly AcademyPin[];
  origin: LatLng | null;
  location: LatLng | null;
  focus: AcademyMapFocus | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onCalloutsChange?: (visible: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<Map>(null);
  const controls = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const pick = useRef(onSelect);
  const notifyCallouts = useRef(onCalloutsChange);
  const selectedPin = useRef(selected);
  const initialViewport = useRef({ pins, origin });
  const fittedExtent = useRef("");
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );

  useLayoutEffect(() => {
    pick.current = onSelect;
    notifyCallouts.current = onCalloutsChange;
    selectedPin.current = selected;
  }, [onSelect, selected, onCalloutsChange]);

  useEffect(() => {
    if (!host.current) return;
    let view: Map;
    try {
      setWorkerUrl(worker);
      const initial = initialViewport.current;
      const { bounds, extent, options } = academyViewport(
        initial.pins,
        initial.origin,
      );
      view = new Map({
        container: host.current,
        style: mapStyle,
        ...(extent
          ? { bounds, fitBoundsOptions: options }
          : {
              center: coordinates({ longitude: 127.8, latitude: 36.4 }),
              zoom: 6,
            }),
        maxZoom: 17,
        pitchWithRotate: false,
        dragRotate: false,
        touchPitch: false,
        attributionControl: { compact: true },
      });
      fittedExtent.current = extent;
    } catch {
      setStatus("failed");
      return;
    }
    map.current = view;
    view.touchZoomRotate.disableRotation();
    view.scrollZoom.disable();
    view.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const timeout = window.setTimeout(() => setStatus("failed"), 12000);
    view.once("load", () => {
      window.clearTimeout(timeout);
      setStatus("ready");
    });
    return () => {
      window.clearTimeout(timeout);
      view.remove();
      map.current = null;
      notifyCallouts.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (!map.current || status !== "ready") return;
    const view = map.current;
    const { bounds, extent, options } = academyViewport(pins, origin);
    const buttons = controls.current;
    const markers: Marker[] = [];
    // Switching licence courses changes pin prices, never the requested camera.
    if (extent && extent !== fittedExtent.current) {
      view.fitBounds(bounds, { ...options, duration: 0 });
    }
    fittedExtent.current = extent;

    function clearPins() {
      markers.splice(0).forEach((marker) => marker.remove());
      buttons.clear();
    }
    function drawPins() {
      clearPins();
      const useLabels = Boolean(origin) || showsLocalArea(view);
      notifyCallouts.current?.(useLabels);
      for (const group of groupPins(view, pins, useLabels)) {
        const button = document.createElement("button");
        button.type = "button";
        if (group.pins.length === 1) {
          const { id, name, feeLabel, location } = group.pins[0];
          button.className = useLabels
            ? "academy-map-pin academy-map-balloon"
            : "academy-map-pin";
          button.setAttribute("aria-label", name + " 지도에서 선택");
          if (useLabels) {
            const title = document.createElement("span");
            title.textContent = name;
            const price = document.createElement("strong");
            price.textContent = feeLabel;
            button.append(title, price);
            button.setAttribute("aria-description", feeLabel);
          }
          button.setAttribute(
            "aria-pressed",
            String(id === selectedPin.current),
          );
          const anchor = document.createElement("span");
          anchor.className = "academy-map-pin-anchor";
          anchor.setAttribute("role", "presentation");
          anchor.append(button);
          // A pin tap selects the school. Keep it out of the map's gesture handlers.
          for (const event of [
            "mousedown",
            "touchstart",
            "touchmove",
            "touchend",
            "touchcancel",
            "dblclick",
          ]) {
            button.addEventListener(event, (gesture) =>
              gesture.stopPropagation(),
            );
          }
          button.addEventListener("mousedown", (event) =>
            event.preventDefault(),
          );
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            pick.current(id);
          });
          buttons.set(id, button);
          markers.push(
            new Marker({
              element: anchor,
              subpixelPositioning: true,
              anchor: useLabels ? "bottom" : "center",
              offset: useLabels ? [0, -5] : [0, 0],
            })
              .setLngLat(coordinates(location))
              .addTo(view),
          );
        } else {
          const count = String(group.pins.length);
          const center = view.unproject([group.x, group.y]);
          button.className = "academy-map-cluster";
          button.setAttribute("aria-label", "학원 " + count + "곳 지도 확대");
          button.textContent = count;
          button.addEventListener("click", () => {
            view.easeTo({
              center,
              zoom: Math.min(individualPinZoom, view.getZoom() + 2),
            });
          });
          markers.push(
            new Marker({ element: button }).setLngLat(center).addTo(view),
          );
        }
      }
    }
    drawPins();
    view.on("moveend", drawPins);
    view.on("resize", drawPins);
    return () => {
      view.off("moveend", drawPins);
      view.off("resize", drawPins);
      clearPins();
    };
  }, [pins, origin, status]);

  useEffect(() => {
    if (!map.current || status !== "ready" || !location) return;
    const element = createCurrentLocationMarker();
    element.classList.add("academy-map-origin");
    const marker = new Marker({
      element,
      anchor: "center",
      subpixelPositioning: true,
    })
      .setLngLat(coordinates(location))
      .addTo(map.current);
    return () => {
      marker.remove();
    };
  }, [location, status]);

  useEffect(() => {
    const view = map.current;
    if (!view || status !== "ready" || !focus) return;
    view.easeTo({
      center: coordinates(focus.point),
      zoom: Math.max(individualPinZoom, view.getZoom()),
      duration: 300,
    });
  }, [focus, status]);

  useEffect(() => {
    for (const [id, button] of controls.current) {
      button.setAttribute("aria-pressed", String(id === selected));
    }
  }, [pins, origin, selected, status]);

  return (
    <>
      <div
        ref={host}
        className="academy-map-canvas"
        aria-hidden={status !== "ready"}
      />
      {status === "loading" && (
        <LoadingStatus className="academy-map-status">
          지도를 불러오는 중…
        </LoadingStatus>
      )}
      {status === "failed" && (
        <p className="academy-map-status" role="status">
          지도를 불러오지 못했어요. 아래 목록에서 주소를 확인할 수 있어요.
        </p>
      )}
    </>
  );
}

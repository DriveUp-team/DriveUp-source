import { useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import type { RoadAddress } from "../api/types";
import { distanceM } from "../map/vehicleMotion";
import type { LatLng } from "../types/driveUp";

type NativeRoute = { owner: string; route_version: number };
type LocationSample = { road: string; remaining: number | null; position?: LatLng | null };

function travelled(a: LocationSample, b: LocationSample) {
  if (a.position && b.position) return distanceM(a.position, b.position);
  if (a.remaining !== null && b.remaining !== null) return Math.abs(a.remaining - b.remaining);
  return 0;
}

export function useCurrentRoadAddress(road: string | null | undefined, remaining: number | null,
  position?: LatLng | null, native?: NativeRoute) {
  const api = useDriveUpApi();
  const name = road?.trim() || "";
  const sample = useRef<LocationSample>({ road: name, remaining, position });
  const owner = native?.owner;
  const version = native?.route_version;
  const available = !!(native || position);
  const scope = owner === undefined ? "browser" : owner + "/" + version;
  const [result, setResult] = useState<{
    scope: string; sample: LocationSample; address: RoadAddress;
  } | null>(null);

  useEffect(() => { sample.current = { road: name, remaining, position }; }, [name, remaining, position]);
  useEffect(() => {
    setResult(null);
    if (!available || !api.getCurrentAddress) return;
    const controller = new AbortController();
    let pending = false;
    let lastAttempt = 0;
    let anchor: LocationSample | undefined;
    const refresh = async () => {
      const current = sample.current;
      const age = Date.now() - lastAttempt;
      if (document.hidden || pending || age < 8000) return;
      if (anchor && current.road === anchor.road && travelled(current, anchor) < 70) return;
      if (!anchor && age < 30000) return;
      const query = owner !== undefined && version !== undefined ? { owner, route_version: version } : current.position;
      if (!query || controller.signal.aborted) return;
      pending = true;
      lastAttempt = Date.now();
      try {
        const address = await api.getCurrentAddress!(query, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (address.road_address || address.locality || address.road_name) {
          anchor = current;
          setResult({ scope, sample: current, address });
        } else anchor = undefined;
      } catch {
        anchor = undefined;
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [api, available, owner, version, scope]);

  if (available && result?.scope === scope && result.sample.road === name &&
      travelled({ road: name, remaining, position }, result.sample) < 180) {
    const { road_address, road_name, locality } = result.address;
    if (road_address && (!name || name === road_name)) return road_address + " 부근";
    return [locality, name || road_name].filter(Boolean).join(" ") || name;
  }
  return name;
}

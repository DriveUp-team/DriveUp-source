import type { LatLng, Place, RouteCandidate } from "../types/driveUp";
import { bearingBetween } from "./vehicleMotion";

export const startArrow = "M 0 -10 L 8 7 L 0 3 L -8 7 Z";
export const finishCenterY = 8;
export const destinationPin = "M0 13.5 C-3 9 -10 3 -10 -2a10 10 0 0 1 20 0c0 5 -7 11 -10 15.5Z";
export const destinationPinColor = "#254E8C";
export const destinationPinAnchor = 26.5 / 28;
export const finishPole = "M 0 5 V -10";
export const finishFlag = "M 0 -10 H 11 V 0 H 0 Z";
export const finishChecks =
  "M 0 -10 H 2.75 V -5 H 0 Z M 5.5 -10 H 8.25 V -5 H 5.5 Z M 2.75 -5 H 5.5 V 0 H 2.75 Z M 8.25 -5 H 11 V 0 H 8.25 Z";

export function startHeading(
  origin: Place | null,
  destination: LatLng | null,
  route: RouteCandidate | undefined,
) {
  if (origin?.deviceHeading !== undefined) return origin.deviceHeading;
  const first = route?.geometry?.[0];
  const next =
    first &&
    route?.geometry?.find(
      (point) =>
        point.latitude !== first.latitude ||
        point.longitude !== first.longitude,
    );
  if (first && next) return bearingBetween(first, next);
  return origin && destination ? bearingBetween(origin, destination) : 0;
}

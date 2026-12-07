import { shortestRotation } from "../map/vehicleMotion";

/** Presentation smoothing, not vehicle steering or a GPS bearing filter. */
export function advanceCameraHeading(
  current: number,
  target: number,
  seconds: number,
) {
  if (![current, target, seconds].every(Number.isFinite) || seconds <= 0)
    return current;
  const dt = Math.min(seconds, 0.05);
  const destination = shortestRotation(current, target);
  const difference = destination - current;
  if (Math.abs(difference) <= 0.12) return destination;
  const eased = difference * (1 - Math.exp(-dt / 0.42));
  const limit = 55 * dt;
  return current + Math.max(-limit, Math.min(limit, eased));
}

import { normalizeHeading } from "./vehicleMotion";

export const chickDirections = [
  "북",
  "북동",
  "동",
  "남동",
  "남",
  "남서",
  "서",
  "북서",
] as const;

/** Screen heading: subtract camera bearing before choosing a sprite. */
export function chickDirection(heading: number, cameraBearing = 0) {
  const relative =
    Number.isFinite(heading) && Number.isFinite(cameraBearing)
      ? normalizeHeading(heading - cameraBearing)
      : 0;
  return Math.floor((relative + 22.5) / 45) % 8;
}

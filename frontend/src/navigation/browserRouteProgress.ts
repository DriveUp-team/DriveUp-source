import type { LatLng } from "../types/driveUp";
import { validGeometry, validPoint } from "../map/geometry";
import type { MemberFix, MemberGuidanceBundle } from "./memberNavigation";

const metersPerDegree = (Math.PI * 6371000) / 180;
export const browserFixLifetimeMs = 4000;
// Same radius used by the member session's /matched endpoint.
const memberMatchRadiusM = 25;
const arrivalRadiusM = 70;

function marksJunction(type: number) {
  return (type >= 1 && type <= 3) || (type >= 5 && type <= 12) || (type >= 14 && type <= 28) ||
    (type >= 30 && type <= 49) || (type >= 70 && type <= 83) || type === 86;
}

export function browserVehicleCourse(coords: Pick<GeolocationCoordinates, "heading" | "speed" | "accuracy">) {
  const { heading, speed, accuracy } = coords;
  if (heading === null || !Number.isFinite(heading) || heading < 0 || heading >= 360 ||
      speed === null || !Number.isFinite(speed) || speed < 2.5 || accuracy <= 0 || accuracy > 25) return undefined;
  return Math.round(heading) % 360;
}

export function goodBrowserFix(fix: MemberFix, now = Date.now()) {
  const age = now - fix.observed_at_ms;
  return (
    validPoint(fix) &&
    Number.isFinite(fix.accuracy_m) &&
    fix.accuracy_m > 0 &&
    fix.accuracy_m <= 30 &&
    Number.isSafeInteger(fix.observed_at_ms) &&
    age >= 0 &&
    age <= browserFixLifetimeMs
  );
}

function eastScale(lat: number) {
  return metersPerDegree * Math.cos((lat * Math.PI) / 180);
}

export function distanceTo(a: LatLng, b: LatLng) {
  return Math.hypot(
    (a.longitude - b.longitude) * eastScale((a.latitude + b.latitude) / 2),
    (a.latitude - b.latitude) * metersPerDegree,
  );
}

export function atMemberDestination(fix: MemberFix, destination: LatLng) {
  return goodBrowserFix(fix) && fix.accuracy_m <= 20 &&
    distanceTo(fix, destination) <= arrivalRadiusM + 1e-8;
}

type Projection = {
  position: LatLng;
  distance: number;
  progress: number;
  heading: number;
};

/** Geometry distances are used for matching. Provider distances drive the display. */
export function browserRouteProgress(bundle: MemberGuidanceBundle) {
  const points = bundle.geometry;
  if (!validGeometry(points))
    throw Error("안내 경로의 위치를 확인하지 못했어요.");
  const lengths = [0];
  const segments = points.slice(1).flatMap((b, i) => {
    const a = points[i];
    const east = eastScale((a.latitude + b.latitude) / 2);
    const dx = (b.longitude - a.longitude) * east;
    const dy = (b.latitude - a.latitude) * metersPerDegree;
    const size = Math.hypot(dx, dy);
    const start = lengths[i];
    lengths.push(start + size);
    return size ? [{ a, b, dx, dy, east, size, start }] : [];
  });
  const total = lengths[lengths.length - 1];
  const anchors = bundle.guides.map((guide) => ({
    guide,
    progress: lengths[guide.geometry_index],
  }));

  function pointAt(progressM: number): LatLng {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (segments[mid].start + segments[mid].size < progressM) lo = mid + 1;
      else hi = mid;
    }
    const segment = segments[lo];
    if (!segment) return points[0];
    const fraction = Math.max(0, Math.min(1, (progressM - segment.start) / segment.size));
    return {
      latitude: segment.a.latitude + (segment.b.latitude - segment.a.latitude) * fraction,
      longitude: segment.a.longitude + (segment.b.longitude - segment.a.longitude) * fraction,
    };
  }

  function project(fix: MemberFix, course?: number, acquiring = false) {
    const candidates: Projection[] = segments.map((s) => {
      const x = (fix.longitude - s.a.longitude) * s.east;
      const y = (fix.latitude - s.a.latitude) * metersPerDegree;
      const fraction = Math.max(
        0,
        Math.min(1, (x * s.dx + y * s.dy) / (s.size * s.size)),
      );
      return {
        position: {
          latitude: s.a.latitude + (s.b.latitude - s.a.latitude) * fraction,
          longitude: s.a.longitude + (s.b.longitude - s.a.longitude) * fraction,
        },
        distance: Math.hypot(x - s.dx * fraction, y - s.dy * fraction),
        progress: s.start + s.size * fraction,
        heading: ((Math.atan2(s.dx, s.dy) * 180) / Math.PI + 360) % 360,
      };
    });
    const nearest = candidates.reduce((a, b) =>
      a.distance <= b.distance ? a : b,
    );
    if (nearest.distance > (acquiring ? memberMatchRadiusM : Math.max(35, fix.accuracy_m + 15)))
      return { status: "off-route" } as const;
    if (nearest.distance > memberMatchRadiusM)
      return { status: "uncertain", reason: "distance" } as const;
    const nearby = candidates.filter(
      p => p.distance <= Math.min(memberMatchRadiusM, nearest.distance + Math.max(4, fix.accuracy_m)),
    );
    // On overlapping outbound/return stretches the GPS course can identify the correct visit.
    const aligned = course === undefined ? [] :
      nearby.filter(p => Math.abs(((course - p.heading + 540) % 360) - 180) <= 60);
    const eligible = aligned.length ? aligned : nearby;
    const best = eligible.reduce((a, b) => a.distance <= b.distance ? a : b);
    return eligible.some(p => Math.abs(p.progress - best.progress) > 50)
      ? ({ status: "uncertain", reason: "ambiguous" } as const)
      : ({ status: "matched", ...best } as const);
  }

  function instruction(progress: number, accuracyM = 0) {
    const nextIndex = anchors.findIndex(
      (a, i) => i > 0 && a.progress > progress + 10,
    );
    const index = nextIndex < 0 ? anchors.length - 1 : nextIndex;
    const next = anchors[index];
    const previous = anchors[index - 1];
    const fraction =
      next.progress > previous.progress
        ? Math.max(
            0,
            Math.min(
              1,
              (progress - previous.progress) /
                (next.progress - previous.progress),
            ),
          )
        : Math.min(1, progress / total);
    const distance =
      previous.guide.route_distance_m +
      (next.guide.route_distance_m - previous.guide.route_distance_m) *
        fraction;
    const remaining = Math.max(0, bundle.distance_m - distance);
    return {
      guide: next.guide,
      upcomingTurn: marksJunction(next.guide.type) && next.progress >= progress && next.progress - progress <= 350
        ? points[next.guide.geometry_index] : undefined,
      road: bundle.road_names?.find(({ from, to }) => lengths[from] <= progress &&
        progress < lengths[to])?.name ?? null,
      speedLimit: bundle.speed_limits?.find(({ start, end }) =>
        (progress - accuracyM) / total >= start && (progress + accuracyM) / total <= end)?.kmh ?? null,
      geometryIndex: lengths.reduce(
        (index, distance, i) => (distance <= progress - accuracyM ? i : index),
        -1,
      ),
      laneProgress: {
        lowerM: progress - accuracyM,
        upperM: progress + accuracyM,
        targetM: next.progress,
        resolve: (anchor: { segmentIndex: number; fraction: number }) => {
          if (
            !anchor ||
            !Number.isSafeInteger(anchor.segmentIndex) ||
            anchor.segmentIndex < 0 ||
            anchor.segmentIndex >= lengths.length - 1 ||
            !Number.isFinite(anchor.fraction) ||
            anchor.fraction < 0 ||
            anchor.fraction > 1
          )
            return null;
          const start = lengths[anchor.segmentIndex],
            end = lengths[anchor.segmentIndex + 1];
          return end > start ? start + (end - start) * anchor.fraction : null;
        },
      },
      distanceToGuide: Math.max(0, next.guide.route_distance_m - distance),
      remaining,
      duration:
        (remaining / Math.max(1, bundle.distance_m)) * bundle.duration_sec,
    };
  }

  return { project, instruction, pointAt, geometryLengthM: total };
}

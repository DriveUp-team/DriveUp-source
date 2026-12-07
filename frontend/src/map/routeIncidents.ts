import type {
  IncidentHistory,
  IncidentReport,
  RouteCandidate,
  RouteIncident,
} from "../types/driveUp";
import { distanceText } from "../lib/format";
import { validPoint } from "./geometry";

function parseItems(values: unknown[]): RouteIncident[] {
  const items: RouteIncident[] = [];
  for (const value of values) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("kind" in value) ||
      !("distance_m" in value) ||
      !("road" in value) ||
      !("restriction" in value) ||
      !validPoint(value)
    )
      continue;
    const { kind, distance_m, road, restriction, latitude, longitude } = value;
    if (
      (kind !== "accident" && kind !== "construction") ||
      typeof distance_m !== "number" ||
      !Number.isFinite(distance_m) ||
      distance_m < 0 ||
      typeof road !== "string" ||
      typeof restriction !== "string"
    )
      continue;
    const source = "source" in value ? value.source : undefined;
    if (source !== undefined && source !== "its" && source !== "gyeonggi")
      continue;
    items.push({
      kind,
      distance_m,
      road,
      restriction,
      latitude,
      longitude,
      source,
    });
  }
  return items.sort((a, b) => a.distance_m - b.distance_m);
}

export function parseIncidentReport(
  value: unknown,
): IncidentReport | undefined {
  if (value == null) return undefined;
  if (
    typeof value !== "object" ||
    !("status" in value) ||
    (value.status !== "available" && value.status !== "partial") ||
    !("items" in value) ||
    !Array.isArray(value.items)
  ) {
    return { status: "unavailable", items: [] };
  }
  const source = "source" in value ? value.source : undefined;
  if (
    source !== undefined &&
    source !== "its" &&
    source !== "gyeonggi" &&
    source !== "its_and_gyeonggi"
  ) {
    return { status: "unavailable", items: [] };
  }
  let validUntilMs: number | undefined;
  if ("valid_until" in value) {
    validUntilMs =
      typeof value.valid_until === "string"
        ? Date.parse(value.valid_until)
        : NaN;
    if (!Number.isFinite(validUntilMs) || validUntilMs <= Date.now()) {
      return { status: "unavailable", items: [] };
    }
  }
  const items = parseItems(value.items);
  return {
    status: items.length === value.items.length ? value.status : "partial",
    source,
    checkedAt:
      "checked_at" in value &&
      typeof value.checked_at === "string" &&
      Number.isFinite(Date.parse(value.checked_at))
        ? value.checked_at
        : undefined,
    validUntilMs,
    items,
  };
}

export function parseIncidentHistory(
  value: unknown,
): IncidentHistory | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("source" in value) ||
    value.source !== "its" ||
    !("checked_at" in value) ||
    typeof value.checked_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value.checked_at) ||
    !Number.isFinite(Date.parse(value.checked_at)) ||
    !("items" in value) ||
    !Array.isArray(value.items)
  )
    return undefined;
  const items = parseItems(value.items).filter(
    (item) => item.source !== "gyeonggi",
  );
  return items.length
    ? { source: "its", checked_at: value.checked_at, items }
    : undefined;
}

export const incidentName = (kind: RouteIncident["kind"]) =>
  kind === "accident" ? "교통사고" : "도로 공사";

export const incidentDistance = (metres: number) =>
  metres < 1000 ? `${Math.round(metres)}m` : distanceText(metres);

export const incidentGlyphs = {
  accident: "M12 3 3 20h18L12 3Zm0 6v4m0 3h.01",
  construction: "M4 11h16v6H4zM6 17v3m12-3v3M6 8V6m12 2V6M7 16l4-4m2 4 4-4",
} as const;

export function routeEvents(route: RouteCandidate) {
  return route.incidents?.items ?? [];
}

export function mapIncidentPins(
  routes: readonly RouteCandidate[],
  selectedId: string | null,
) {
  const pins = new Map<string, { routeId: string; event: RouteIncident }>();
  for (const route of routes) {
    if (selectedId && route.id !== selectedId) continue;
    for (const event of routeEvents(route)) {
      const key = `${event.kind}/${event.latitude.toFixed(6)}/${event.longitude.toFixed(6)}`;
      if (!pins.has(key)) pins.set(key, { routeId: route.id, event });
    }
  }
  return [...pins.values()];
}

export function incidentSummary(report?: IncidentReport) {
  const items = report?.items ?? [];
  return (["accident", "construction"] as const)
    .flatMap((kind) => {
      const count = items.filter((item) => item.kind === kind).length;
      return count ? [`${incidentName(kind)} ${count}건`] : [];
    })
    .join(" · ");
}

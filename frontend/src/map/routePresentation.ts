import type { RouteCandidate } from "../types/driveUp";

const colors = [
  "#8446B5",
  "#1765BE",
  "#A4521C",
  "#A14E3D",
  "#5D668E",
  "#775A36",
  "#A44C79",
  "#476931",
];

export function routePresentation(routes: RouteCandidate[], routeId: string) {
  const index = routes.findIndex((route) => route.id === routeId);
  return {
    letter: String.fromCharCode(65 + index),
    color: colors[index % colors.length],
  };
}

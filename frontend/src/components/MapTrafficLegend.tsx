import { guidanceTrafficColors, trafficColors } from "../map/traffic";

export default function MapTrafficLegend({ navigation = false }: { navigation?: boolean }) {
  const colors = navigation ? guidanceTrafficColors : trafficColors;
  const legend = [
    ["원활", colors.clear],
    ["서행", colors.slow],
    ["정체", colors.heavy],
    ["정보 없음", colors.unknown],
  ];
  return (
    <ul
      aria-label="선택 경로의 교통 상태"
      className="pointer-events-none absolute left-2 top-2 z-10 m-0 flex max-w-[calc(100%-64px)] list-none flex-wrap gap-x-3 gap-y-1 rounded-card bg-white/95 px-2.5 py-1.5 text-[11px] text-ink shadow-sm"
    >
      {legend.map(([label, color]) => (
        <li key={label} className="flex items-center gap-1">
          <span
            aria-hidden="true"
            className="h-1 w-3 rounded-full"
            style={{ backgroundColor: color }}
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

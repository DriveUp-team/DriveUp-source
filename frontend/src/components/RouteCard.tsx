import type { RouteCandidate } from "../types/driveUp";
import {
  congestionText,
  countText,
  distanceText,
  NO_INFO,
  toMinutes,
} from "../lib/format";
import { Badge } from "./ui";

export function RouteIdentity({
  route,
  isFastest,
  selected,
}: {
  route: RouteCandidate;
  isFastest: boolean;
  selected: boolean;
}) {
  return (
    <div className="route-identity">
      <div className="route-identity-badges">
        {isFastest && <Badge tone="fast">가장 빠른 경로</Badge>}
        {!isFastest && (
          <Badge tone="none">{route.label}</Badge>
        )}
      </div>
      <span className="route-selection-label">
        <span aria-hidden="true" className="route-selection-mark">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path
              d="m3.5 8 3 3L12.5 5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        {selected ? "선택됨" : "선택"}
      </span>
    </div>
  );
}

export function RouteMetrics({ route }: { route: RouteCandidate }) {
  const minutes = toMinutes(route.duration_sec);
  return (
    <div className="route-metrics mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {minutes === null ? (
        <span className="text-[22px] font-semibold italic text-sub">
          시간 {NO_INFO}
        </span>
      ) : (
        <span className="route-duration font-display text-[40px] leading-none tracking-tight">
          {minutes >= 60 && (
            <span>
              {Math.floor(minutes / 60)}
              <span className="ml-1 font-sans text-[18px] font-semibold">
                시간
              </span>
            </span>
          )}
          <span>
            {minutes % 60}
            <span className="ml-1 font-sans text-[18px] font-semibold">분</span>
          </span>
        </span>
      )}
      <span className="text-[16px] text-sub">
        {distanceText(route.distance_m)}
      </span>
    </div>
  );
}

type Props = {
  route: RouteCandidate;
  isFastest: boolean;
  /** 표시 수치에서 직접 만든 사실 비교 문구 */
  facts: string[];
  selected: boolean;
  onSelect: () => void;
  source?: string;
  compact?: boolean;
};

export default function RouteCard({
  route,
  isFastest,
  facts,
  selected,
  onSelect,
  source,
  compact = false,
}: Props) {
  const lines = [
    ...(facts.length ? [`가장 빠른 후보보다 ${facts.join(" · ")}`] : []),
    ...(route.within_time_budget === false
      ? ["내 추가 허용시간을 넘는 경로예요."]
      : []),
  ];
  return (
    <button
      data-action="card"
      type="button"
      role="radio"
      data-route-card-id={route.id}
      aria-checked={selected}
      onClick={onSelect}
      className={`route-card route-choice-surface ${compact ? "route-card--compact" : ""} w-full rounded-card p-5 text-left text-ink`}
    >
      <RouteIdentity
        route={route}
        isFastest={isFastest}
        selected={selected}
      />
      <RouteMetrics route={route} />
      <dl className="mt-4 grid grid-cols-3 gap-2">
        {[
          [
            source === "REPLAY" || source === "REAL" ? "좌회전 안내" : "좌회전",
            countText(route.left_turn_count),
          ],
          ["유턴", countText(route.uturn_count)],
          ["혼잡", congestionText(route.congestion)],
          ...(route.right_turn_count !== undefined
            ? [["우회전", countText(route.right_turn_count)]]
            : []),
          ...(route.complex_maneuvers !== undefined
            ? [["복잡 안내", countText(route.complex_maneuvers)]]
            : []),
        ].map(([k, v]) => (
          <div
            key={k}
            className="min-w-0 rounded-[16px] bg-ink/[0.06] px-3 py-2"
          >
            <dt className="text-[13px] text-sub">{k}</dt>
            <dd
              className={`text-[16px] font-semibold ${v === NO_INFO ? "text-sub italic" : ""}`}
            >
              {v}
            </dd>
          </div>
        ))}
      </dl>
      {(source === "REPLAY" || source === "REAL") && (
        <p className="route-card-note mt-2 text-[13px] text-sub">
          회전 횟수는 카카오 안내 기준이에요. 지도 전체 모양만으로 셀 때와
          차이가 날 수 있어요.
        </p>
      )}
      {lines.length > 0 && (
        <ul className="mt-4 space-y-1 border-t border-ink/10 pt-3 text-[15px] leading-6">
          {lines.map((r) => (
            <li key={r} className="flex gap-2">
              <span aria-hidden className="text-route">
                •
              </span>
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}
    </button>
  );
}

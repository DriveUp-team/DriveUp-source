import { useEffect, useRef, useState } from "react";
import { distanceText, minutesText } from "../lib/format";
import type { LatLng } from "../types/driveUp";
import { useCurrentRoadAddress } from "./useCurrentRoadAddress";
import "../components/versioned-guidance.css";

type SpeedProps = {
  overspeed?: boolean;
  limit?: number | null;
  speed?: number | null;
  speedValidUntil?: number | null;
};

export function GuidanceSpeed({ limit, speed, speedValidUntil, overspeed }: SpeedProps) {
  const [, refreshSpeed] = useState(0);
  useEffect(() => {
    if (speedValidUntil == null) return;
    const remainingMs = speedValidUntil - Date.now();
    if (remainingMs <= 0) return;
    const timer = window.setTimeout(() => refreshSpeed((version) => version + 1), remainingMs + 1);
    return () => window.clearTimeout(timer);
  }, [speedValidUntil]);
  const fresh = speedValidUntil != null && Date.now() < speedValidUntil;
  const currentSpeed = fresh ? speed : null;
  const postedLimit = fresh ? limit : null;
  const above = Boolean(overspeed && currentSpeed != null && postedLimit != null && currentSpeed > postedLimit);
  return (
    <div className="live-speed-instruments" data-overspeed={above}>
      <div className="live-speed-current" aria-label={currentSpeed == null ? "현재 속도 정보 없음" : `현재 속도 ${currentSpeed}km/h${above ? ", 제한속도 초과" : ""}`}>
        <span>현재 속도{above && <b className="live-speed-excess">초과</b>}</span>
        <div><strong>{currentSpeed ?? "–"}</strong><small>km/h</small></div>
      </div>
      <div className="live-speed-posted">
        <span>제한속도</span>
        <span className={`live-speed-sign${postedLimit == null ? " is-unknown" : ""}`}
          aria-label={postedLimit == null ? "도로 제한속도 정보 없음" : `도로 제한속도 ${postedLimit}km/h`}>
          {postedLimit ?? "–"}
        </span>
      </div>
    </div>
  );
}

export default function GuidanceFooter({
  destination,
  remaining,
  seconds,
  road,
  position,
  nativeRoute,
  limit,
  speed,
  speedValidUntil,
  showSpeed = true,
  overspeed,
  updating = false,
  routeKey,
}: SpeedProps & {
  destination?: string;
  remaining: number | null;
  seconds: number | null;
  road?: string | null;
  position?: LatLng | null;
  nativeRoute?: { owner: string; route_version: number };
  showSpeed?: boolean;
  updating?: boolean;
  routeKey: string;
}) {
  const addressLabel = useCurrentRoadAddress(road, remaining, position, nativeRoute);
  const [showPosition, setShowPosition] = useState(false);
  const displayAddress = !updating && showPosition && Boolean(addressLabel);
  const lastEstimate = useRef<{ key: string; seconds: number; remaining: number } | null>(null);
  useEffect(() => {
    if (!updating && seconds != null && remaining != null)
      lastEstimate.current = { key: routeKey, seconds, remaining };
  }, [routeKey, seconds, remaining, updating]);
  const previous = updating && lastEstimate.current?.key === routeKey ? lastEstimate.current : null;
  const shownSeconds = previous?.seconds ?? seconds;
  const shownRemaining = previous?.remaining ?? remaining;
  useEffect(() => {
    const timer = window.setInterval(() => setShowPosition((current) => !current), 5000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="live-guidance-footer" data-native-map-overlay>
      {showSpeed && <GuidanceSpeed speed={speed} overspeed={overspeed} limit={limit} speedValidUntil={speedValidUntil} />}
      <div className="live-guidance-footer-copy">
        <div className="live-guidance-place">
          <span>{displayAddress ? "현재 위치" : "목적지"}</span>
          <strong>{displayAddress
            ? addressLabel
            : destination || "선택한 도착점"}</strong>
        </div>
        {updating && !previous ? <span className="live-estimate-pending">도착 정보 갱신 중</span> :
          <dl className="live-guidance-remaining">
            <div><dt>{previous ? "직전 시간" : "남은 시간"}</dt><dd>{shownSeconds !== null && shownSeconds < 60 ? "1분 미만" : minutesText(shownSeconds)}</dd></div>
            <div><dt>{previous ? "직전 거리" : "남은 거리"}</dt><dd>{shownRemaining !== null && shownRemaining < 1000 ? `${Math.round(shownRemaining)}m` : distanceText(shownRemaining)}</dd></div>
          </dl>}
      </div>
    </div>
  );
}

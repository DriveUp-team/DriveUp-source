import type { ReactNode } from "react";
import { distanceText, minutesText } from "../lib/format";
import Mascot from "./Mascot";
import { IconBtn } from "./ui";

export function TripResultHeading({
  onBack,
  backLabel = "주행 기록 목록으로",
}: {
  onBack?: () => void;
  backLabel?: string;
}) {
  return (
    <header className="trip-result-heading">
      {onBack && (
        <IconBtn label={backLabel} onClick={onBack}>
          <span aria-hidden="true">←</span>
        </IconBtn>
      )}
      <h1 id="trip-result-title">주행 결과</h1>
    </header>
  );
}

export function TripOutcome({
  title,
  completed,
  children,
  announce = false,
}: {
  title: string;
  completed: boolean;
  children: ReactNode;
  announce?: boolean;
}) {
  return (
    <section
      className="trip-outcome"
      data-completed={completed}
      aria-labelledby="trip-outcome-title"
    >
      <div>
        {children && <p className="trip-outcome-meta">{children}</p>}
        <h2 id="trip-outcome-title" aria-live={announce ? "polite" : undefined}>{title}</h2>
      </div>
      <Mascot pose={completed ? "celebrate" : "prepare"} />
    </section>
  );
}

export function drivenDistanceText(distance: number | null, partial = false) {
  if (distance === null) return "측정 기록 없음";
  const amount = distance < 1000 ? `${Math.round(distance)}m` : distanceText(distance);
  return partial ? `${amount} (일부 구간)` : amount;
}

export function TripResultMetrics({
  distance,
  partial = false,
  duration,
}: {
  distance: number | null;
  partial?: boolean;
  duration: number | null;
}) {
  return (
    <dl className="trip-plan-values">
      <div>
        <dt>최종 주행 거리</dt>
        <dd>{drivenDistanceText(distance, partial)}</dd>
      </div>
      <div>
        <dt>예상 소요 시간</dt>
        <dd>{minutesText(duration)}</dd>
      </div>
    </dl>
  );
}

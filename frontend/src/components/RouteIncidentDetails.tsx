import {
  incidentDistance,
  incidentName,
  incidentSummary,
} from "../map/routeIncidents";
import type {
  IncidentHistory,
  IncidentReport,
  RouteIncident,
} from "../types/driveUp";
import AppIcon from "./AppIcon";

const seoulDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
});
const seoulTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Seoul",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function IncidentList({ items }: { items: RouteIncident[] }) {
  return (
    <ul>
      {items.map((event, index) => {
        const distance = incidentDistance(event.distance_m);
        return (
          <li key={index}>
            <div className="route-incident-location">
              <strong data-kind={event.kind}>
                <AppIcon name={event.kind} size={16} />
                {incidentName(event.kind)}
              </strong>
              <span>출발 후 {distance}</span>
            </div>
            {event.road && <span>{event.road}</span>}
            {event.restriction && <p>{event.restriction}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export const regionalIncidentNotice = "현재 실시간 사고·공사 정보는 경기도만 지원해요.";

export default function RouteIncidentDetails({
  report,
  history,
}: {
  report?: IncidentReport;
  history?: IncidentHistory;
}) {
  const date = history ? new Date(history.checked_at) : undefined;
  const checked = report?.checkedAt ? new Date(report.checkedAt) : undefined;
  return (
    <>
      {report?.items.length ? (
        <details className="route-incidents">
          <summary>
            현재 사고·공사 <strong>{incidentSummary(report)}</strong>
          </summary>
          <IncidentList items={report.items} />
          {(checked || report.status === "partial") && (
            <p>
              {checked && <>{seoulTime.format(checked)} 확인</>}
              {checked && report.status === "partial" && " · "}
              {report.status === "partial" && "일부 구간만 확인"}
            </p>
          )}
        </details>
      ) : (
        <p className="route-incident-empty">
          {report?.status === "available"
            ? "현재 접수된 사고·공사 없음"
            : regionalIncidentNotice}
          {checked && <span> · {seoulTime.format(checked)} 확인</span>}
        </p>
      )}
      {history && date && (
        <details className="route-incidents route-incident-history">
          <summary>
            <span className="route-incident-history-title">
              <strong>지난 사고·공사 기록</strong>
              <small>{seoulDate.format(date)}에 확인한 기록이에요.</small>
            </span>
          </summary>
          <IncidentList items={history.items} />
          <dl className="route-incident-history-meta">
            <div>
              <dt>기록 확인 시각</dt>
              <dd>
                <time dateTime={history.checked_at}>
                  {seoulDate.format(date)} {seoulTime.format(date)}
                </time>
              </dd>
            </div>
          </dl>
        </details>
      )}
    </>
  );
}

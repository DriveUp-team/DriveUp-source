import { MAX_ENTRIES, type TripHistoryEntry } from "../lib/tripHistory";
import { minutesText } from "../lib/format";
import Mascot from "./Mascot";
import { Button, Notice } from "./ui";
import "./trip-history.css";

const historyDay = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
});
const historyTime = new Intl.DateTimeFormat("ko-KR", {
  hour: "numeric",
  minute: "2-digit",
});

export type TripHistoryProps = {
  entries: readonly TripHistoryEntry[];
  historyError: string;
  historyLoading: boolean;
  sessionOnly: boolean;
  onHistoryRetry: () => void;
  onOpen: (id: string) => void;
};

function HistoryRow({
  entry,
  onOpen,
}: {
  entry: TripHistoryEntry;
  onOpen: TripHistoryProps["onOpen"];
}) {
  const { finish, route } = entry;
  const replay = finish.usedReplay || finish.locationSource === "REPLAY";
  const source = replay
    ? "가상 이동"
    : finish.locationSource === "LIVE"
      ? entry.reward ? "주행 완료" : "안내 종료"
      : "위치 확인 전";
  return (
    <li>
      <button
        type="button"
        data-action="card"
        className="trip-history-row"
        onClick={() => onOpen(entry.id)}
      >
        <span className="trip-history-info">
          <span className="trip-history-top">
            <time dateTime={new Date(entry.endedAt).toISOString()}>
              {historyTime.format(entry.endedAt)}
            </time>
            <span
              className="trip-history-source"
              data-source={replay ? "REPLAY" : finish.locationSource}
            >
              {source}
            </span>
          </span>
          <strong className="trip-history-route">
            <span className="trip-history-place" title={entry.originName}>
              {entry.originName || "출발지 미지정"}
            </span>
            <span>→</span>
            <span className="trip-history-place" title={entry.destinationName}>
              {entry.destinationName || "목적지 미지정"}
            </span>
          </strong>
          <span className="trip-history-metrics">
            <span>최종 주행 거리 측정 기록 없음</span>
            <span>예상 {minutesText(route.duration_sec)}</span>
            {entry.reward && (
              <span className="trip-history-xp">
                +{entry.reward.awarded_xp.toLocaleString("ko-KR")} XP
              </span>
            )}
          </span>
        </span>
        <span className="trip-history-chevron" aria-hidden="true">
          ›
        </span>
      </button>
    </li>
  );
}

export default function TripHistory({
  entries,
  historyError,
  sessionOnly,
  onHistoryRetry,
  onOpen,
}: TripHistoryProps) {
  const days = new Map<string, TripHistoryEntry[]>();
  for (const entry of entries) {
    const day = historyDay.format(entry.endedAt);
    const group = days.get(day);
    if (group) group.push(entry);
    else days.set(day, [entry]);
  }
  return (
    <div className="trip-history">
      <p className="small-note">
        {sessionOnly ? "이번 세션" : "이 기기"}에서 종료한 안내를 최근{" "}
        {MAX_ENTRIES}개까지 표시해요.
      </p>
      {historyError && (
        <Notice
          tone="warn"
          title="기기 저장소를 확인해 주세요"
          action={
            <Button type="button" variant="light" onClick={onHistoryRetry}>
              다시 확인
            </Button>
          }
        >
          {historyError}
        </Notice>
      )}
      {!entries.length && !historyError && (
        <div className="empty-record trip-history-empty">
          <Mascot pose="empty" />
          <h2>아직 주행 기록이 없어요</h2>
          <p>안내를 종료하면 이곳에서 경로와 주행 결과를 다시 볼 수 있어요.</p>
        </div>
      )}
      {Array.from(days, ([day, trips]) => (
        <section className="trip-history-day" key={day} aria-label={day}>
          <h2>{day}</h2>
          <ul>
            {trips.map((entry) => (
              <HistoryRow key={entry.id} entry={entry} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

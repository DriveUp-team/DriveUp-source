import { useEffect, useRef, useState } from "react";
import { isAbortError } from "../api/errors";
import { Button, Notice } from "../components/ui";
import Mascot from "../components/Mascot";
import { avatarNames, CurrentAvatarArt } from "../components/AvatarArt";
import { useMemberAvatar } from "../components/MemberAvatarProvider";
import RecordPullToRefresh from "../components/RecordPullToRefresh";
import SavedCompletionCount from "../components/SavedCompletionCount";
import AppIcon from "../components/AppIcon";
import { growthSavedEvent } from "../hooks/useAchievementNotices";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import {
  TripNotificationBanner,
  useTripNotifications,
} from "../components/NotificationSettings";
import { minutesText } from "../lib/format";
import {
  isMemberNavigationEnded,
  memberTripSummary,
  tripRewardLabels,
  type MemberNavigationAttempt,
  type MemberNavigationClient,
} from "./memberNavigation";
import "../components/trip-history.css";
import {
  TripOutcome,
  TripResultMetrics,
  drivenDistanceText,
  TripResultHeading,
} from "../components/TripResultOverview";
import "../components/trip-result.css";
import "./member-history.css";
import { useBackLayer } from "./useScreenBack";
import { clearDestination } from "./activeDestination";

const day = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
});
const time = new Intl.DateTimeFormat("ko-KR", {
  hour: "2-digit",
  minute: "2-digit",
});

export function MemberTripResult({
  attempt,
  onBack,
  onResume,
  savedNow = false,
}: {
  attempt: MemberNavigationAttempt;
  onBack: () => void;
  onResume?: (attempt: MemberNavigationAttempt) => void;
  savedNow?: boolean;
}) {
  const summary = memberTripSummary(attempt);
  const { kind } = useMemberAvatar();
  const ended = isMemberNavigationEnded(attempt);
  useEffect(() => {
    if (ended) clearDestination(attempt.id);
  }, [ended, attempt.id]);
  useBackLayer(onBack);
  const { notice, dismiss, tripSaved } = useTripNotifications(
    savedNow && ended ? attempt.id : null,
  );
  useEffect(() => {
    if (!savedNow || !ended) return;
    tripSaved(attempt.id);
    if (attempt.state === "ARRIVAL_ESTIMATED")
      window.dispatchEvent(new Event(growthSavedEvent));
  }, [savedNow, ended, tripSaved, attempt.id, attempt.state]);
  const completed = attempt.state === "ARRIVAL_ESTIMATED";
  const crossDay =
    summary.finishedAt !== null &&
    day.format(summary.startedAt) !== day.format(summary.finishedAt);
  return (
    <section className="trip-result" aria-label="회원 주행 결과">
      <TripResultHeading onBack={onBack} backLabel="주행 기록으로 돌아가기" />
      <TripOutcome
        title={summary.status}
        completed={completed}
        announce={savedNow && ended}
      >
        {day.format(summary.startedAt)}
      </TripOutcome>
      <TripNotificationBanner notice={notice} onDismiss={dismiss} />
      <section
        className="trip-result-panel"
        aria-labelledby="trip-summary-title"
      >
        <div className="trip-route-heading">
          <h2 id="trip-summary-title">안내 요약</h2>
          {ended && <span>저장 완료</span>}
        </div>
        <TripResultMetrics
          distance={summary.drivenDistanceM}
          partial={attempt.driven_distance_partial}
          duration={summary.plannedDurationSec}
        />
        <dl className="trip-end-values trip-result-divider">
          <div>
            <dt>안내 시작</dt>
            <dd>
              <time dateTime={attempt.started_at}>
                {time.format(summary.startedAt)}
              </time>
            </dd>
          </div>
          {summary.finishedAt !== null && attempt.finished_at && (
            <div>
              <dt>안내 종료</dt>
              <dd>
                <time dateTime={attempt.finished_at}>
                  {crossDay && day.format(summary.finishedAt) + " "}
                  {time.format(summary.finishedAt)}
                </time>
              </dd>
            </div>
          )}
        </dl>
      </section>
      {ended && (
        <section
          className="trip-result-panel trip-result-reward"
          aria-labelledby="member-trip-reward"
        >
          <div className="trip-award-total">
            <div className="trip-reward-head">
              <span className="trip-reward-icon">
                <AppIcon name="star" size={19} />
              </span>
              <h2 id="member-trip-reward">이번 주행 경험치</h2>
            </div>
            {typeof attempt.awarded_xp === "number" && (
              <strong>+{attempt.awarded_xp.toLocaleString("ko-KR")} XP</strong>
            )}
          </div>
          {attempt.reward_breakdown && attempt.reward_status === "AWARDED" ? (
            <dl className="trip-xp-items" aria-label="경험치 지급 내역">
              {attempt.reward_breakdown.map(
                ({ kind: rewardKind, count, xp }) => (
                  <div key={rewardKind}>
                    <dt>
                      {tripRewardLabels[rewardKind]}
                      {count > 1 && <small> · {count}회</small>}
                    </dt>
                    <dd>+{xp.toLocaleString("ko-KR")} XP</dd>
                  </div>
                ),
              )}
            </dl>
          ) : (
            <p className="trip-result-note">
              {attempt.reward_status === "AWARDED"
                ? "이 기록에는 총 지급 경험치만 저장돼 있어요."
                : summary.rewardReason}
            </p>
          )}
          {kind && (
            <div className="member-trip-avatar">
              <CurrentAvatarArt kind={kind} />
              <span>현재 아바타 · {avatarNames[kind]}</span>
            </div>
          )}
        </section>
      )}
      <footer className="trip-result-actions">
        {!ended && onResume && (
          <Button type="button" onClick={() => onResume(attempt)}>
            이전 안내 확인
          </Button>
        )}
        <Button
          type="button"
          variant={!ended && onResume ? "light" : "primary"}
          onClick={onBack}
        >
          기록으로 돌아가기
        </Button>
      </footer>
    </section>
  );
}

export default function MemberHistoryScreen({
  client,
  onResume,
}: {
  client: MemberNavigationClient;
  onResume?: (attempt: MemberNavigationAttempt) => void;
}) {
  const [entries, setEntries] = useState<MemberNavigationAttempt[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selected, setSelected] = useState<MemberNavigationAttempt | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const {
    data: growth,
    busy: growthBusy,
    error: growthError,
    load: refreshGrowth,
  } = useGrowthSnapshot();
  const request = useRef<AbortController | null>(null);
  const retryPage = useRef<number | undefined>(undefined);

  async function load(before?: number) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    retryPage.current = before;
    setLoading(true);
    setError("");
    try {
      const result = await client.history(
        { limit: 20, before },
        controller.signal,
      );
      if (controller.signal.aborted || request.current !== controller) return;
      const items = import.meta.env.DEV
        ? result.items
        : result.items.filter((item) => item.location_source === "LIVE");
      setEntries((old) =>
        before === undefined
          ? items
          : [
              ...old,
              ...items.filter(
                (item) => !old.some((prior) => prior.id === item.id),
              ),
            ],
      );
      setCursor(result.next_cursor);
    } catch (reason) {
      if (
        !controller.signal.aborted &&
        request.current === controller &&
        !isAbortError(reason)
      )
        setError(
          "회원 주행 기록을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.",
        );
    } finally {
      if (!controller.signal.aborted && request.current === controller)
        setLoading(false);
    }
  }

  useEffect(() => {
    setEntries([]);
    setSelected(null);
    setCursor(null);
    void load();
    return () => request.current?.abort();
  }, [client]);

  if (selected)
    return (
      <MemberTripResult
        attempt={selected}
        onBack={() => setSelected(null)}
        onResume={onResume}
      />
    );
  return (
    <RecordPullToRefresh
      busy={loading || growthBusy}
      loadingLabel={loading ? "주행 기록을 불러오는 중…" : undefined}
      onRefresh={async () => {
        await Promise.all([load(), refreshGrowth()]);
      }}
    >
      <section
        className="screen member-history-screen member-history-overview"
        aria-label="회원 주행 기록"
      >
        <header className="member-history-header">
          <h1>주행 기록</h1>
        </header>
        {growth && (
          <div className="history-count-summary">
            <SavedCompletionCount completed={growth.completed_sessions} />
            <span aria-hidden="true">
              <AppIcon name="history" size={34} />
            </span>
          </div>
        )}
        {growthError && (
          <p className="small-note">
            저장된 이용 완료 횟수를 불러오지 못했어요.
          </p>
        )}
        {error && (
          <Notice
            tone="warn"
            title="기록을 불러오지 못했어요"
            action={
              <Button
                type="button"
                variant="light"
                onClick={() => void load(retryPage.current)}
              >
                다시 시도
              </Button>
            }
          >
            {error}
          </Notice>
        )}
        {!loading && !error && !entries.length && (
          <div className="empty-record trip-history-empty">
            <Mascot pose="empty" />
            <h2>아직 회원 주행 기록이 없어요</h2>
            <p>안내를 종료하고 저장한 결과가 이곳에 표시돼요.</p>
          </div>
        )}
        {entries.length > 0 && (
          <h2 className="history-list-title">최근 주행</h2>
        )}
        <ul className="member-history-list">
          {entries.map((entry) => {
            const summary = memberTripSummary(entry);
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  data-action="card"
                  className="trip-history-row"
                  onClick={() => setSelected(entry)}
                >
                  <span className="trip-history-info">
                    <span className="trip-history-top">
                      <strong className="trip-history-route">
                        {summary.status}
                      </strong>
                      {isMemberNavigationEnded(entry) && (
                        <span
                          className="trip-history-xp"
                          data-awarded={entry.reward_status === "AWARDED"}
                        >
                          {entry.reward_status === "NOT_CONNECTED"
                            ? summary.rewardLabel
                            : `+${entry.awarded_xp.toLocaleString("ko-KR")} XP`}
                        </span>
                      )}
                    </span>
                    <time dateTime={entry.started_at}>
                      {day.format(summary.startedAt)} ·{" "}
                      {time.format(summary.startedAt)}
                    </time>
                    <span className="trip-history-metrics">
                      <span>최종 주행 거리 {drivenDistanceText(summary.drivenDistanceM, entry.driven_distance_partial)}</span>
                      <span>
                        예상 {minutesText(summary.plannedDurationSec)}
                      </span>
                      {entry.location_source === "REPLAY" && (
                        <span>가상 이동</span>
                      )}
                    </span>
                  </span>
                  <span className="trip-history-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {cursor !== null && !loading && !error && (
          <Button
            type="button"
            variant="light"
            onClick={() => void load(cursor)}
          >
            이전 기록 더 보기
          </Button>
        )}
      </section>
    </RecordPullToRefresh>
  );
}

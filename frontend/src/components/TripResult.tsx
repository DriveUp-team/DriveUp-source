import type { ReactNode } from "react";
import type { TripHistoryReward, TripHistoryRoute } from "../lib/tripHistory";
import { countText, NO_INFO } from "../lib/format";
import {
  TripOutcome,
  TripResultMetrics,
  TripResultHeading,
} from "./TripResultOverview";
import AppIcon from "./AppIcon";
import { Button } from "./ui";
import "./trip-result.css";

export type TripFinishSnapshot = {
  locationSource: "NONE" | "LIVE" | "REPLAY";
  usedReplay: boolean;
  progress: number | null;
  elapsedSec: number;
  replayEndReached: boolean;
  selfReportAvailable?: boolean;
};

// The finish response owns the award. A pre-finish level is optional and
// lets us describe a level change without deriving the server's level rules.
export type TripRewardReceipt = TripHistoryReward;
export type TripSelfReport = {
  status: "idle" | "saving" | "error";
  onSubmit: () => void;
};

function elapsedText(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return NO_INFO;
  const total = Math.floor(seconds);
  if (total < 60) return `${total}초`;
  const minutes = Math.floor(total / 60);
  return minutes < 60
    ? `${minutes}분 ${total % 60}초`
    : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

function progressText(progress: number | null) {
  if (
    progress === null ||
    !Number.isFinite(progress) ||
    progress < 0 ||
    progress > 1
  )
    return NO_INFO;
  return `${Math.floor(progress * 100)}%`;
}

function RewardSummary({
  replay,
  reward,
  selfReport,
}: {
  replay: boolean;
  reward?: TripRewardReceipt;
  selfReport?: TripSelfReport;
}) {
  const leveledUp =
    reward &&
    !reward.already_completed &&
    reward.awarded_xp > 0 &&
    reward.previousLevel != null &&
    reward.level > reward.previousLevel;
  let levelText = "미확정";
  if (reward) {
    levelText = leveledUp
      ? `Lv.${reward.previousLevel} → Lv.${reward.level} · 레벨업`
      : `Lv.${reward.level} · ${reward.avatar_stage}`;
  } else if (replay) {
    levelText = "레벨 변화 없음";
  }
  return (
    <section
      className="trip-result-panel trip-result-reward"
      aria-labelledby="trip-reward-title"
    >
      <div className="trip-reward-head">
        <span className="trip-reward-icon">
          <AppIcon name="star" size={19} />
        </span>
        <h2 id="trip-reward-title">경험치와 레벨</h2>
      </div>
      <dl className="trip-reward-values">
        <div>
          <dt>이번 획득 경험치</dt>
          <dd>
            {reward
              ? `+${reward.awarded_xp.toLocaleString("ko-KR")} XP`
              : replay
                ? "+0 XP"
                : "미확정"}
          </dd>
        </div>
        <div>
          <dt>{leveledUp ? "레벨업" : "아바타 레벨"}</dt>
          <dd>{levelText}</dd>
        </div>
      </dl>
      {reward ? (
        <p className="trip-result-note">
          {reward.already_completed
            ? "이미 보상을 받은 이용 기록이에요."
            : "직접 확인한 이용 완료가 기록됐어요."}{" "}
          누적 {reward.xp.toLocaleString("ko-KR")} XP · {reward.avatar_stage}{" "}
          단계
        </p>
      ) : replay ? (
        <p className="trip-result-note">가상 이동은 성장 보상에서 제외돼요.</p>
      ) : selfReport ? (
        <>
          <p className="trip-result-note">
            선택한 경로를 이용했다면 직접 완료를 확인해 주세요.
          </p>
          {selfReport.status === "error" && (
            <p role="alert" className="trip-result-error">
              완료 기록을 확인하지 못했어요. 다시 시도해 주세요.
            </p>
          )}
          <Button
            type="button"
            variant="light"
            loading={selfReport.status === "saving"}
            onClick={selfReport.onSubmit}
          >
            {selfReport.status === "saving"
              ? "완료 확인 중"
              : selfReport.status === "error"
                ? "완료 확인 다시 시도"
                : "이용 완료 직접 확인"}
          </Button>
        </>
      ) : (
        <p className="trip-result-note">
          확인된 이용 완료 기록이 없어 경험치와 레벨 변화를 표시할 수 없어요.
        </p>
      )}
    </section>
  );
}

export default function TripResult({
  route,
  originName,
  destinationName,
  finish,
  reward,
  selfReport,
  onAvatar,
  onDone,
  onOpenLogin,
  notice,
  endedAt,
  historyHref,
  onBack,
  doneLabel = "홈으로",
}: {
  route: TripHistoryRoute;
  originName?: string;
  destinationName?: string;
  finish: TripFinishSnapshot;
  reward?: TripRewardReceipt;
  selfReport?: TripSelfReport;
  onAvatar?: () => void;
  onDone: () => void;
  onOpenLogin?: () => void;
  notice?: ReactNode;
  historyHref?: string;
  endedAt?: number;
  onBack?: () => void;
  doneLabel?: string;
}) {
  const replay = finish.usedReplay || finish.locationSource === "REPLAY";
  const eligible = !replay && finish.locationSource === "LIVE";
  return (
    <section className="trip-result" aria-labelledby="trip-result-title">
      <TripResultHeading onBack={onBack} />
      <TripOutcome
        completed={eligible && !!reward}
        title={
          replay
            ? "가상 이동 종료"
            : eligible && reward
              ? "주행 완료"
              : "안내 종료"
        }
      >
        {endedAt !== undefined && (
          <time dateTime={new Date(endedAt).toISOString()}>
            {new Intl.DateTimeFormat("ko-KR", {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(endedAt)}
          </time>
        )}
      </TripOutcome>
      {notice}
      <section className="trip-result-panel" aria-labelledby="trip-route-title">
        <div className="trip-route-heading">
          <h2 id="trip-route-title">선택한 경로</h2>
          <span>{route.label}</span>
        </div>
        <dl className="trip-result-stops">
          <div>
            <dt>출발</dt>
            <dd>{originName || NO_INFO}</dd>
          </div>
          <div>
            <dt>목적지</dt>
            <dd>{destinationName || NO_INFO}</dd>
          </div>
        </dl>
        <TripResultMetrics
          distance={null}
          duration={route.duration_sec}
        />
        <p className="trip-result-note">
          경로상 좌회전 {countText(route.left_turn_count)} · 유턴{" "}
          {countText(route.uturn_count)}
        </p>
      </section>
      <section className="trip-result-panel" aria-labelledby="trip-end-title">
        <h2 id="trip-end-title">안내 종료 기록</h2>
        <dl className="trip-end-values">
          <div>
            <dt>안내 경과 시간</dt>
            <dd>{elapsedText(finish.elapsedSec)}</dd>
          </div>
          <div>
            <dt>
              {finish.locationSource === "REPLAY"
                ? "재생 종료 위치"
                : "마지막 경로 위치"}
            </dt>
            <dd>{progressText(finish.progress)}</dd>
          </div>
        </dl>
      </section>
      <RewardSummary
        replay={replay}
        reward={eligible ? reward : undefined}
        selfReport={
          eligible && finish.selfReportAvailable ? selfReport : undefined
        }
      />
      <footer className="trip-result-actions">
        {onAvatar && (
          <Button type="button" variant="light" onClick={onAvatar}>
            아바타 상세 보기
          </Button>
        )}
        {historyHref && (
          <a
            className="primary-action trip-history-link"
            data-action="primary"
            href={historyHref}
          >
            주행 기록 보기
          </a>
        )}
        <Button
          type="button"
          variant={historyHref ? "light" : "primary"}
          onClick={onDone}
        >
          {doneLabel}
        </Button>
        {replay && finish.replayEndReached && onOpenLogin && (
          <Button type="button" variant="light" onClick={onOpenLogin}>
            로그인 화면 열기
          </Button>
        )}
      </footer>
    </section>
  );
}

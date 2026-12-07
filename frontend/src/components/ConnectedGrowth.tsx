import { useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import type { GrowthSnapshot } from "../api/growth";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import { Button, IconBtn, LoadingStatus, Notice } from "./ui";
import AvatarArt, { avatarNames, avatarStages } from "./AvatarArt";
import { useMemberAvatar } from "./MemberAvatarProvider";
import RecordPullToRefresh from "./RecordPullToRefresh";
import AppIcon from "./AppIcon";
import "./achievement-catalog.css";

function upcomingGoals(data: GrowthSnapshot) {
  if (data.next_achievements?.length) return data.next_achievements;
  if (data.next_achievement) return [data.next_achievement];
  // Legacy snapshots carry the arrival count even if the server omitted the goals.
  const completed = data.completed_sessions;
  const target = completed ? (Math.floor(completed / 5) + 1) * 5 : 1;
  return [
    {
      title: completed ? `이용 완료 ${target}회` : "첫 이용 완료",
      completed,
      target,
    },
  ];
}

function UpcomingAchievements({ data }: { data: GrowthSnapshot }) {
  return (
    <div className="achievement-goals">
      {upcomingGoals(data).map((goal) => (
        <div className="achievement-goal" key={goal.title}>
          <div>
            <strong>{goal.title}</strong>
            <span>
              {goal.completed} / {goal.target}
            </span>
          </div>
          <progress
            aria-label={goal.title}
            value={goal.completed}
            max={goal.target}
          />
        </div>
      ))}
    </div>
  );
}

function CatalogProgress({ data }: { data: GrowthSnapshot }) {
  const [next, ...later] = upcomingGoals(data);
  const percent = (next.completed / next.target) * 100;
  return (
    <section aria-label="다음 업적" className="catalog-progress">
      <div className="catalog-focus">
        <div>
          <h2>다음 업적</h2>
          <strong>{next.title}</strong>
          <p>
            {(next.target - next.completed).toLocaleString("ko-KR")}회 남았어요
          </p>
        </div>
        <div
          className="catalog-ring"
          role="progressbar"
          aria-label={next.title}
          aria-valuenow={next.completed}
          aria-valuemin={0}
          aria-valuemax={next.target}
          aria-valuetext={`${next.target}회 중 ${next.completed}회`}
        >
          <svg viewBox="0 0 80 80" aria-hidden="true" focusable="false">
            <circle cx="40" cy="40" r="36" />
            <circle
              cx="40"
              cy="40"
              r="36"
              pathLength="100"
              strokeDasharray={`${percent} 100`}
              visibility={next.completed ? undefined : "hidden"}
            />
          </svg>
          <span aria-hidden="true">
            {next.target < 1000 ? (
              <>
                <b>{next.completed}</b> / {next.target}
              </>
            ) : (
              <b>{Math.floor(percent)}%</b>
            )}
          </span>
        </div>
      </div>
      {later.length > 0 && (
        <ul className="catalog-later">
          {later.map((goal) => (
            <li key={goal.title}>
              <span>{goal.title}</span>
              <progress
                value={goal.completed}
                max={goal.target}
                aria-label={goal.title}
              />
              <small>
                {goal.completed} / {goal.target}
              </small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CatalogEarned({ achievements }: { achievements: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const previewCount = 4;
  const visible = expanded ? achievements : achievements.slice(0, previewCount);
  return (
    <section className="catalog-earned" aria-label="획득한 업적">
      <div className="catalog-section-head">
        <h2 className="catalog-section-title">획득한 업적</h2>
        <span>{achievements.length}개</span>
      </div>
      {achievements.length ? (
        <ul className="catalog-stamps" id="catalog-earned-badges">
          {visible.map((title) => (
            <li key={title}>
              <AppIcon name="star" size={15} />
              {title}
            </li>
          ))}
        </ul>
      ) : (
        <p className="small-note">아직 획득한 업적이 없어요.</p>
      )}
      {achievements.length > previewCount && (
        <button
          className="catalog-earned-more"
          type="button"
          aria-controls="catalog-earned-badges"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? "접기"
            : `${achievements.length - previewCount}개 더 보기`}
        </button>
      )}
    </section>
  );
}

function UnearnedAchievements({ data }: { data: GrowthSnapshot | null }) {
  const [useGoalCount, setUseGoalCount] = useState(10);
  const earned = new Set(data?.achievements ?? []);
  const completed = data?.completed_sessions;
  const xp = data?.xp;
  const firstTarget = (Math.floor((completed ?? 0) / 5) + 1) * 5;
  const groups = [
    {
      title: "경로 탐색",
      goals: [
        {
          title: "첫 경로 검색",
          progress: "실제 경로 1회 검색",
          pastThreshold: false,
        },
      ],
    },
    {
      title: "이용 완료",
      goals: [
        {
          title: "첫 이용 완료",
          progress: "위치로 확인된 안내 완료 1회",
          pastThreshold: (completed ?? 0) >= 1,
        },
        ...Array.from({ length: useGoalCount }, (_, index) => {
          const goal = firstTarget + index * 5;
          return {
            title: `이용 완료 ${goal}회`,
            progress:
              completed === undefined
                ? `안내 완료 ${goal}회`
                : `${completed} / ${goal}회`,
            pastThreshold: false,
          };
        }),
      ],
    },
    {
      title: "아바타 성장",
      goals: avatarStages.slice(1).map((stage) => ({
        title: `${stage.name} 아바타`,
        progress:
          xp === undefined
            ? `${stage.fromXp} XP`
            : `${Math.min(xp, stage.fromXp).toLocaleString("ko-KR")} / ${stage.fromXp} XP`,
        pastThreshold: xp !== undefined && xp >= stage.fromXp,
      })),
    },
  ];
  return (
    <section
      className="catalog-categories"
      aria-label={data ? "미달성 업적" : "업적별 획득 조건"}
    >
      <h2 className="catalog-section-title">
        {data ? "미달성 업적" : "업적별 획득 조건"}
      </h2>
      {groups.map(({ title, goals }) => {
        const remaining = goals.filter((goal) => !earned.has(goal.title));
        return (
          <details key={title} className="catalog-disclosure">
            <summary>
              <span>{title}</span>
              <i aria-hidden="true" />
            </summary>
            {remaining.length ? (
              <ul>
                {remaining.map((goal) => (
                  <li key={goal.title}>
                    <div>
                      <strong>{goal.title}</strong>
                      <small>{goal.progress}</small>
                    </div>
                    {data && (
                      <span>
                        {goal.pastThreshold ? "기록 미확인" : "미달성"}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small-note">
                이 카테고리의 업적을 모두 획득했어요.
              </p>
            )}
            {title === "이용 완료" && (
              <button
                type="button"
                className="achievement-catalog-link"
                onClick={() => setUseGoalCount((count) => count + 10)}
              >
                이용 완료 업적 더 보기
              </button>
            )}
          </details>
        );
      })}
    </section>
  );
}

export function AchievementCatalog({ onBack }: { onBack: () => void }) {
  const { source } = useDriveUpApi();
  const { data, busy, error, load } = useGrowthSnapshot();
  const [view, setView] = useState<"badges" | "xp">("badges");
  return (
    <section
      className="secondary-screen achievement-catalog"
      aria-labelledby="achievement-catalog-title"
    >
      <header className="flex items-center gap-3">
        <IconBtn label="이전 화면으로" onClick={onBack}>
          ←
        </IconBtn>
        <h1 id="achievement-catalog-title">업적 도감</h1>
      </header>
      <div className="record-tabs" role="tablist" aria-label="도감 보기">
        {(["badges", "xp"] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`catalog-tab-${key}`}
            aria-controls={`catalog-panel-${key}`}
            aria-selected={view === key}
            tabIndex={view === key ? 0 : -1}
            onClick={() => setView(key)}
            onKeyDown={(event) => {
              let target: typeof view;
              if (event.key === "Home") target = "badges";
              else if (event.key === "End") target = "xp";
              else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                target = key === "xp" ? "badges" : "xp";
              else return;
              event.preventDefault();
              setView(target);
              document.getElementById(`catalog-tab-${target}`)?.focus();
            }}
          >
            {key === "badges" ? "내 업적" : "XP 받는 방법"}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="catalog-panel-badges"
        aria-labelledby="catalog-tab-badges"
        hidden={view !== "badges"}
        tabIndex={0}
      >
        <div className="catalog-content">
          {busy && <LoadingStatus>업적을 불러오는 중…</LoadingStatus>}
          {error && (
            <Notice
              tone="error"
              title="업적을 불러오지 못했어요"
              action={
                <Button variant="light" onClick={() => void load()}>
                  다시 시도
                </Button>
              }
            >
              {error}
            </Notice>
          )}
          {data && (
            <>
              <CatalogProgress data={data} />
              <hr className="achievement-section-divider" />
              <CatalogEarned achievements={data.achievements} />
            </>
          )}
          {source.kind === "mock" && (
            <p className="small-note">
              로그인하면 내 업적의 달성 여부를 볼 수 있어요.
            </p>
          )}
          {(data || source.kind === "mock") && (
            <UnearnedAchievements data={data} />
          )}
        </div>
      </div>
      <div
        role="tabpanel"
        id="catalog-panel-xp"
        aria-labelledby="catalog-tab-xp"
        hidden={view !== "xp"}
        tabIndex={0}
      >
        <div className="catalog-content">
          {data && (
            <div className="catalog-focus catalog-balance">
              <div>
                <h2>현재 경험치</h2>
                <strong>
                  {data.xp.toLocaleString("ko-KR")} <small>XP</small>
                </strong>
              </div>
            </div>
          )}
          <section
            className="catalog-payments"
            aria-labelledby="member-xp-heading"
          >
            <h2 className="catalog-section-title" id="member-xp-heading">
              XP 지급 조건
            </h2>
            <dl className="member-xp-rules">
              <div>
                <dt>
                  첫 경로 검색 <strong>+5 XP</strong>
                </dt>
                <dd>경로를 검색해 처음으로 길을 찾으면 계정당 한 번 쌓여요.</dd>
              </div>
              <div>
                <dt>
                  주행 완료 <strong>+20 XP</strong>
                </dt>
                <dd>
                  처음 선택한 경로로 도착하면 받아요. 아래 구간 보상도 주행이 끝난 뒤 결과에서 확인할 수 있어요.
                </dd>
              </div>
              <div>
                <dt>좌회전 · 우회전 · 합류 <strong>구간당 +2 XP</strong></dt>
                <dd>처음 선택한 경로의 안내 지점을 실제로 통과하면 받아요.</dd>
              </div>
              <div>
                <dt>비보호 좌회전 · 무신호 교차로 <strong>구간당 +4 XP</strong></dt>
                <dd>도로 자료에서 확인된 곳에만 적용돼요.</dd>
              </div>
              <div>
                <dt>제한속도 준수 <strong>구간당 +5 XP</strong></dt>
                <dd>일반 도로와 어린이 보호구역에서 적용 속도와 구간 전체의 주행 속도가 확인되면 받아요.</dd>
              </div>
            </dl>
          </section>
          <details className="catalog-disclosure member-xp-exceptions">
            <summary>
              <span>추가 XP가 없는 경우</span>
              <i aria-hidden="true" />
            </summary>
            <ul>
              <li>재탐색으로 경로가 바뀐 뒤 도착하면 주행 기록만 저장돼요.</li>
              <li>같은 통과는 한 번씩 집계해요. 비보호 좌회전은 +4 XP, 보호구역 속도 준수는 +5 XP만 받아요.</li>
              <li>구간이나 속도를 확인하기 어려운 곳은 해당 보상에서 제외돼요.</li>
              <li>안내 시작 전 취소하거나 도착 전에 직접 종료한 경우</li>
              <li>
                저장된 주행을 재생하거나 같은 주행의 도착이 다시 기록된 경우
              </li>
              <li>업적 배지 획득 시 배지 자체의 추가 보상은 0 XP예요.</li>
            </ul>
          </details>
        </div>
      </div>
    </section>
  );
}

export default function ConnectedGrowth({
  onOpenCatalog,
}: {
  onOpenCatalog: () => void;
}) {
  const api = useDriveUpApi();
  const { data, error, unavailable, busy, load } = useGrowthSnapshot();
  const memberAvatar = useMemberAvatar();
  const kind = data?.avatar_kind ?? memberAvatar.kind;
  const nextStage = avatarStages.find(
    (stage) => stage.level === (data?.level ?? 0) + 1,
  );
  const account =
    (api.source.kind === "http" || api.source.kind === "native") &&
    api.source.accountScoped;
  return (
    <RecordPullToRefresh
      busy={busy}
      loadingLabel={busy ? "성장 기록을 불러오는 중…" : undefined}
      onRefresh={load}
    >
      {!account && (
        <p className="small-note">
          현재 연결된 시험 사용자 기록 · 개인 계정 로그인과 별개
        </p>
      )}
      {error && (
        <Notice
          tone={unavailable ? "info" : "error"}
          title={
            unavailable
              ? "성장 기록 서비스 준비 중"
              : "성장 기록을 확인하지 못했어요"
          }
          action={
            <Button
              type="button"
              variant="light"
              disabled={busy}
              onClick={() => void load()}
            >
              다시 시도
            </Button>
          }
        >
          {error}
        </Notice>
      )}
      {data && (
        <div className="achievement-stack growth-overview">
          <div className="driver-summary growth-overview-hero">
            <div>
              <span className="growth-avatar-level">
                Lv.{data.level} · {data.avatar_stage}
              </span>
              <h2>{kind ? avatarNames[kind] : "내 아바타"}</h2>
              <strong className="growth-xp-total">
                {data.xp.toLocaleString("ko-KR")} <small>XP</small>
              </strong>
              <p className="growth-next-stage">
                {nextStage
                  ? `다음 단계까지 ${Math.max(0, nextStage.fromXp - data.xp).toLocaleString("ko-KR")} XP`
                  : "마지막 성장 단계에 도달했어요."}
              </p>
            </div>
            <AvatarArt kind={kind} level={data.level} fallbackPose="growth" />
          </div>
          <section className="achievement-panel" aria-label="다음 업적">
            <header className="achievement-panel-header">
              <h2 className="achievement-heading">다음 업적</h2>
              <button
                type="button"
                className="achievement-catalog-link"
                onClick={onOpenCatalog}
              >
                업적 도감 →
              </button>
            </header>
            <UpcomingAchievements data={data} />
          </section>
          <hr className="achievement-section-divider" />
          <CatalogEarned achievements={data.achievements} />
          <p className="small-note">{data.notice}</p>
        </div>
      )}
    </RecordPullToRefresh>
  );
}

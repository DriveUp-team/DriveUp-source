import { useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import type { GrowthSnapshot } from "../api/growth";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import AvatarArt, { avatarNames, avatarStages as stages } from "./AvatarArt";
import { useMemberAvatar } from "./MemberAvatarProvider";
import { Button, IconBtn, LoadingStatus, Notice } from "./ui";
import "./avatar-detail.css";

const example: GrowthSnapshot = {
  xp: 125,
  level: 2,
  avatar_stage: "입문",
  completed_sessions: 6,
  achievements: ["첫 경로 검색", "첫 이용 완료"],
  notice: "예시 프로필로 성장 단계를 살펴볼 수 있어요.",
};

export default function AvatarDetail({ onBack }: { onBack: () => void }) {
  const { source } = useDriveUpApi();
  const { data, busy, error, unavailable, load } = useGrowthSnapshot();
  const memberAvatar = useMemberAvatar();
  const [previewLevel, setPreviewLevel] = useState<number | null>(null);
  const isExample = source.kind === "mock";
  const profile = isExample ? example : data;
  const kind = data?.avatar_kind ?? memberAvatar.kind;
  const current = stages.find(
    (stage) =>
      stage.level === profile?.level && stage.name === profile.avatar_stage,
  );
  const preview = stages.find((stage) => stage.level === previewLevel);
  const shown = preview ?? current ?? (!profile ? stages[0] : undefined);
  const personal = !!profile && !preview;
  const name = personal ? profile.avatar_stage : shown?.name;
  const pose = shown?.pose ?? "profile";
  const next =
    current && stages.find((stage) => stage.level === current.level + 1);
  const showProgress =
    profile &&
    current &&
    next &&
    profile.xp >= current.fromXp &&
    profile.xp < next.fromXp;

  return (
    <section className="avatar-detail" aria-labelledby="avatar-title">
      <header className="avatar-header">
        <IconBtn label="이전 화면으로" onClick={onBack}>
          ←
        </IconBtn>
        <h1 id="avatar-title">아바타 상세</h1>
      </header>
      <div className="avatar-portrait" aria-live="polite" aria-atomic="true">
        {shown && (
          <AvatarArt
            key={shown.level}
            kind={kind}
            level={shown.level}
            fallbackPose={pose}
            alt={`${name} 단계 ${kind ? avatarNames[kind] : "병아리"}`}
          />
        )}
        <div className="avatar-identity">
          <span className="avatar-eyebrow">
            {personal
              ? isExample
                ? "예시 아바타"
                : "내 아바타"
              : "단계 미리보기"}
          </span>
          <h2>{kind ? avatarNames[kind] : name}</h2>
          <p className="avatar-identity-stage">
            <span>Lv. {personal ? profile.level : shown?.level}</span>
            {kind && <span>{name}</span>}
          </p>
        </div>
      </div>
      <section className="avatar-section" aria-labelledby="avatar-record-title">
        <h2 id="avatar-record-title">
          {isExample ? "예시 성장 기록" : "성장 기록"}
        </h2>
        {busy && (
          <LoadingStatus className="avatar-read-status">성장 기록을 불러오는 중…</LoadingStatus>
        )}
        {error && (
          <Notice
            tone={unavailable ? "info" : "error"}
            title={
              unavailable
                ? "성장 기록 서비스 준비 중"
                : "성장 기록을 불러오지 못했어요"
            }
            action={
              <Button variant="light" onClick={() => void load()}>
                다시 시도
              </Button>
            }
          >
            {error}
          </Notice>
        )}
        {profile && (
          <div className="avatar-record">
            {!isExample && (
              <p className="avatar-source">
                {(source.kind === "http" || source.kind === "native") &&
                source.accountScoped
                  ? "로그인 계정의 기록"
                  : "팀 서버 시험 사용자 기록"}
              </p>
            )}
            {showProgress && (
              <div className="avatar-progress">
                <p>
                  <span>다음 단계 · {next.name}</span>
                  <strong>
                    {(next.fromXp - profile.xp).toLocaleString("ko-KR")} XP 남음
                  </strong>
                </p>
                <progress
                  aria-label="다음 아바타 단계까지의 진행도"
                  value={profile.xp - current.fromXp}
                  max={next.fromXp - current.fromXp}
                />
              </div>
            )}
            {current && !next && profile.xp >= current.fromXp && (
              <p className="avatar-stage-complete">
                마지막 성장 단계에 도달했어요.
              </p>
            )}
            <dl className="avatar-metrics">
              {preview && (
                <div>
                  <dt>현재 레벨</dt>
                  <dd>Lv. {profile.level.toLocaleString("ko-KR")}</dd>
                </div>
              )}
              <div>
                <dt>누적 경험치</dt>
                <dd>{profile.xp.toLocaleString("ko-KR")} XP</dd>
              </div>
              <div>
                <dt>이용 완료</dt>
                <dd>{profile.completed_sessions.toLocaleString("ko-KR")}회</dd>
              </div>
            </dl>
          </div>
        )}
      </section>
      <section className="avatar-section" aria-labelledby="avatar-stages-title">
        <h2 id="avatar-stages-title">성장 단계</h2>
        <div className="avatar-stages">
          {stages.map((stage) => (
            <button
              type="button"
              data-action="card"
              key={stage.level}
              aria-label={`${stage.name} 단계 미리보기`}
              aria-current={stage === current ? "step" : undefined}
              aria-pressed={stage.level === shown?.level}
              onClick={() =>
                setPreviewLevel(
                  stage === current || preview === stage ? null : stage.level,
                )
              }
            >
              <AvatarArt
                kind={kind}
                level={stage.level}
                fallbackPose={stage.pose}
              />
              <span className="avatar-stage-name">{stage.name}</span>
              <span className="avatar-stage-threshold">{stage.fromXp} XP</span>
            </button>
          ))}
        </div>
      </section>
      {profile && (
        <section
          className="avatar-section"
          aria-labelledby="avatar-awards-title"
        >
          <h2 id="avatar-awards-title">
            획득한 업적 <small>{profile.achievements.length}개</small>
          </h2>
          {profile.achievements.length ? (
            <ul className="avatar-awards">
              {profile.achievements.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          ) : (
            <p className="avatar-read-status">아직 획득한 업적이 없어요.</p>
          )}
          <p className="avatar-notice">{profile.notice}</p>
        </section>
      )}
    </section>
  );
}

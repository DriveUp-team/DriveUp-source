import { useState, type ReactNode } from "react";
import GuidancePreview, {
  type StoredReplayGuide,
} from "../preview/GuidancePreview";
import type { TripFinishSnapshot } from "./TripResult";
import welcomeLandscape from "../assets/welcome-landscape.png";
import Mascot from "./Mascot";
import AccountAvatarCard from "./AccountAvatarCard";
import AppIcon from "./AppIcon";
import { useMemberAvatar } from "./MemberAvatarProvider";
import { ServerConnection } from "./NativeConnection";
import PreparationStatus from "./PreparationStatus";
import LicenseHub from "./LicenseHub";
import { useScreenBack } from "../navigation/useScreenBack";
import { Button, SampleTag } from "./ui";
import type { Place, RouteCandidate } from "../types/driveUp";
import { useDriveUpApi } from "../api/ApiContext";
import ConnectedGrowth from "./ConnectedGrowth";
import RecordPullToRefresh from "./RecordPullToRefresh";
import SavedCompletionCount from "./SavedCompletionCount";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import TripHistory, { type TripHistoryProps } from "./TripHistory";
import "./account-actions.css";

function PublicAcademies({ onBack }: { onBack: () => void }) {
  return (
    <main className="app-shell academy-public min-h-dvh bg-night">
      <div className="license-public-layout mx-auto max-w-[620px]">
        <button
          type="button"
          onClick={onBack}
          className="px-5 py-2 text-sm font-semibold text-sub"
        >
          ← 돌아가기
        </button>
        <LicenseHub />
      </div>
    </main>
  );
}

export function Welcome({
  onStart,
  onEmailLogin,
  emailPanel,
  onSocialLogin,
  loginNotice,
  loginBusy = false,
  loginPreparation,
  startLabel = "로그인 없이 시작하기",
}: {
  onStart?: () => void;
  onEmailLogin?: () => void;
  emailPanel?: ReactNode;
  onSocialLogin?: (provider: "google" | "kakao") => void;
  loginNotice?: string;
  loginBusy?: boolean;
  loginPreparation?: {
    phase: "account" | "browser";
    title: string;
    message: string;
  };
  startLabel?: string;
}) {
  const [provider, setProvider] = useState<"카카오" | "Google" | null>(null);
  const [showAcademies, setShowAcademies] = useState(false);
  useScreenBack(showAcademies ? () => setShowAcademies(false) : null);
  if (showAcademies)
    return <PublicAcademies onBack={() => setShowAcademies(false)} />;
  return (
    <main
      className="welcome welcome-v2 screen-enter"
      data-preparing={loginPreparation?.phase}
    >
      <div className="welcome-illustration">
        <img
          src={welcomeLandscape}
          alt="초록 언덕 사이로 이어진 도로를 달리는 빨간 자동차와 도트 병아리"
          width="1024"
          height="1536"
        />
        <div className="welcome-copy">
          {!onSocialLogin && <SampleTag />}
          <h1>
            Drive<span>U</span>p
          </h1>
          <p>
            가장 빠른 길이 아니라,
            <br />
            나에게 더 편한 길을 찾아요.
          </p>
        </div>
      </div>
      <div className="welcome-actions">
        {loginPreparation ? (
          <PreparationStatus {...loginPreparation} />
        ) : (
          emailPanel || (
            <>
              {(onSocialLogin || import.meta.env.DEV) && (
                <div className="social-logins" aria-label="간편 로그인">
                  <button
                    data-action="secondary"
                    data-provider="kakao"
                    className="social-login kakao-login"
                    disabled={loginBusy}
                    onClick={() =>
                      onSocialLogin
                        ? onSocialLogin("kakao")
                        : setProvider("카카오")
                    }
                    aria-describedby="login-preview-note"
                  >
                    <svg aria-hidden="true" viewBox="0 0 24 24">
                      <path
                        fill="currentColor"
                        d="M12 3C5.9 3 1 6.7 1 11.2c0 2.9 2 5.4 5 6.8l-1 3.8c-.1.3.2.5.5.3l4.4-2.9c.7.1 1.4.2 2.1.2 6.1 0 11-3.7 11-8.2S18.1 3 12 3Z"
                      />
                    </svg>
                    <span>카카오로 로그인</span>
                  </button>
                  <button
                    data-action="secondary"
                    className="social-login google-login"
                    disabled={loginBusy}
                    onClick={() =>
                      onSocialLogin
                        ? onSocialLogin("google")
                        : setProvider("Google")
                    }
                    aria-describedby="login-preview-note"
                  >
                    <svg aria-hidden="true" viewBox="0 0 24 24">
                      <path
                        fill="#4285F4"
                        d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.51h3.24c1.9-1.75 2.98-4.32 2.98-7.36Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 22c2.7 0 4.96-.9 6.62-2.41l-3.24-2.51c-.9.6-2.04.96-3.38.96-2.61 0-4.82-1.76-5.61-4.13H3.04v2.59A10 10 0 0 0 12 22Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M6.39 13.91a6 6 0 0 1 0-3.82V7.5H3.04a10 10 0 0 0 0 9l3.35-2.59Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 5.96c1.47 0 2.79.51 3.82 1.51l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.96 5.5l3.35 2.59C7.18 7.72 9.39 5.96 12 5.96Z"
                      />
                    </svg>
                    <span>Google로 로그인</span>
                  </button>
                </div>
              )}
              {(onSocialLogin || onEmailLogin) && (
                <p id="login-preview-note">
                  {onSocialLogin
                    ? "로그인하면 길안내와 주행 기록을 이용할 수 있어요."
                    : onEmailLogin
                      ? "카카오·Google 로그인은 연결 준비 중이에요."
                      : "로그인 서비스에 연결할 수 없어요."}
                </p>
              )}
              {loginNotice && (
                <p role="status" className="login-feedback">
                  {loginNotice}
                </p>
              )}
              {provider && (
                <div role="status" className="login-feedback">
                  {provider} 로그인은 아직 연결 준비 중이에요.
                  <br />
                  {onEmailLogin
                    ? "이메일 로그인을 이용해 주세요."
                    : "아래 버튼으로 먼저 둘러볼 수 있어요."}
                </div>
              )}
              {onEmailLogin && (
                <button
                  data-action="secondary"
                  className="social-login google-login"
                  onClick={onEmailLogin}
                >
                  이메일로 로그인
                </button>
              )}
            </>
          )
        )}
        {onStart && !emailPanel && (
          <button data-action="quiet" className="guest-start" onClick={onStart}>
            {startLabel}
            {!loginPreparation && <span aria-hidden>→</span>}
          </button>
        )}
        {onSocialLogin && !loginBusy && !loginPreparation && !emailPanel && (
          <button
            type="button"
            className="guest-start"
            data-action="quiet"
            onClick={() => setShowAcademies(true)}
          >
            로그인 없이 운전학원 비교
          </button>
        )}
      </div>
    </main>
  );
}

export type GrowthTab = "achievements" | "history";

export function Growth({
  tab,
  onTabChange,
  historyContent,
  onOpenLogin,
  onOpenCatalog,
  ...history
}: TripHistoryProps & {
  tab: GrowthTab;
  onTabChange: (tab: GrowthTab) => void;
  historyContent?: ReactNode;
  onOpenLogin?: () => void;
  onOpenCatalog: () => void;
}) {
  const mock = useDriveUpApi().source.kind === "mock";
  return (
    <section
      className="secondary-screen growth-screen"
      data-testid={mock ? undefined : "connected-growth"}
    >
      <header>
        <h1>내 성장 기록</h1>
        {mock && <SampleTag />}
      </header>
      <div
        className="record-tabs growth-view-tabs"
        role="tablist"
        aria-label="성장 기록"
      >
        {(["achievements", "history"] as const).map((key) => (
          <button
            key={key}
            type="button"
            data-action="chip"
            role="tab"
            id={`growth-tab-${key}`}
            aria-controls={`growth-panel-${key}`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => onTabChange(key)}
            onKeyDown={(event) => {
              let next: GrowthTab;
              if (event.key === "Home") next = "achievements";
              else if (event.key === "End") next = "history";
              else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                next = key === "achievements" ? "history" : "achievements";
              else return;
              event.preventDefault();
              onTabChange(next);
              document.getElementById(`growth-tab-${next}`)?.focus();
            }}
          >
            {key === "achievements" ? "업적" : "주행 기록"}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="growth-panel-achievements"
        aria-labelledby="growth-tab-achievements"
        hidden={tab !== "achievements"}
        tabIndex={0}
      >
        {tab === "achievements" &&
          (mock ? (
            <GrowthPreview onOpenLogin={onOpenLogin} />
          ) : (
            <ConnectedGrowth onOpenCatalog={onOpenCatalog} />
          ))}
      </div>
      <div
        role="tabpanel"
        id="growth-panel-history"
        aria-labelledby="growth-tab-history"
        hidden={tab !== "history"}
        tabIndex={0}
      >
        {tab === "history" &&
          (historyContent ?? <LocalTripHistory {...history} />)}
      </div>
    </section>
  );
}

function LocalTripHistory(history: TripHistoryProps) {
  const { data, busy, load } = useGrowthSnapshot();
  return (
    <RecordPullToRefresh
      busy={history.historyLoading || busy}
      loadingLabel={
        history.historyLoading ? "주행 기록을 불러오는 중…" : undefined
      }
      onRefresh={async () => {
        await Promise.all([history.onHistoryRetry(), load()]);
      }}
    >
      <SavedCompletionCount completed={data?.completed_sessions} />
      {!history.historyLoading && <TripHistory {...history} />}
    </RecordPullToRefresh>
  );
}

function GrowthPreview({ onOpenLogin }: { onOpenLogin?: () => void }) {
  return (
    <>
      {onOpenLogin && (
        <Button type="button" variant="light" onClick={onOpenLogin}>
          로그인하고 내 성장 기록 보기
        </Button>
      )}
      <div className="driver-summary">
        <Mascot pose="growth" alt="별 트로피를 든 병아리" />
        <div>
          <strong>첫 출발을 준비해요</strong>
          <p>한 번의 도전이 자신감이 되도록.</p>
          <span className="small-note">성장 데이터 연결 예정</span>
        </div>
      </div>
      <h2>작은 도전들</h2>
      {[
        ["✦", "첫 경로 검색", "나에게 맞는 길을 찾아봐요."],
        ["⚑", "첫 주행 완료", "첫 도전을 기록할 준비 중이에요."],
        ["⌁", "새로운 길 도전", "조금씩 익숙한 길을 넓혀가요."],
      ].map(([icon, title, desc]) => (
        <div className="achievement" key={title}>
          <span aria-hidden>{icon}</span>
          <div>
            <strong>{title}</strong>
            <p>{desc}</p>
          </div>
          <small>준비 중</small>
        </div>
      ))}
      <p className="small-note">
        화면 시안이에요. 경험치와 업적은 실제로 저장되지 않아요.
      </p>
    </>
  );
}

export function Account({
  avatarInvitation,
  onProfile,
  onAvatar,
  onSavedPlaces,
  onAchievementCatalog,
  onHelp,
  onSources,
  onNotifications,
  authenticated = false,
  onSignOut,
  onOpenLogin,
}: {
  avatarInvitation?: ReactNode;
  onProfile: () => void;
  onAvatar: () => void;
  onSavedPlaces: () => void;
  onAchievementCatalog: () => void;
  onHelp: () => void;
  onSources: () => void;
  onNotifications: () => void;
  authenticated?: boolean;
  onSignOut?: () => void;
  onOpenLogin?: () => void;
}) {
  const { source } = useDriveUpApi();
  const { kind } = useMemberAvatar();
  const canSignOut = authenticated && onSignOut;
  return (
    <section className="secondary-screen account-screen account-view">
      <header>
        <h1>내 정보</h1>
        {!authenticated && <SampleTag />}
      </header>
      <AccountAvatarCard kind={kind} onOpen={onAvatar} />
      {avatarInvitation}
      <div className="account-menu">
        {!authenticated && onOpenLogin && (
          <button
            className="account-login"
            type="button"
            data-action="quiet"
            onClick={onOpenLogin}
          >
            로그인
          </button>
        )}
        {(
          [
            {
              title: "운전 관리",
              rows: [
                ["wheel", "내 운전 성향", onProfile],
                ["star", "즐겨찾는 장소", onSavedPlaces],
                ["book", "업적 도감", onAchievementCatalog],
              ],
            },
            {
              title: "앱 관리",
              rows: [
                ["settings", "환경 설정", onNotifications],
                ["help", "도움말", onHelp],
                ["book", "출처", onSources],
              ],
            },
          ] as const
        ).map(({ title, rows }) => (
          <section
            key={title}
            aria-label={title}
            className="account-menu-group"
          >
            <h2>{title}</h2>
            {rows.map(([icon, label, open]) => (
              <button
                key={label}
                type="button"
                data-action="card"
                onClick={open}
              >
                <span className="account-menu-icon">
                  <AppIcon name={icon} size={20} />
                </span>
                {label}
                <span className="account-arrow" aria-hidden="true" />
              </button>
            ))}
          </section>
        ))}
      </div>
      {source.kind === "native" && !source.accountScoped && (
        <ServerConnection />
      )}
      {canSignOut && (
        <footer className="account-signout">
          <button type="button" data-action="quiet" onClick={onSignOut}>
            로그아웃
          </button>
        </footer>
      )}
    </section>
  );
}

export function DemoGuide({
  route,
  mapSource,
  guides,
  onEnd,
  onBack,
}: {
  origin: Place | null;
  destination: Place | null;
  routes: RouteCandidate[];
  route: RouteCandidate;
  mapSource?: string;
  guides?: readonly StoredReplayGuide[];
  onEnd: (finish: TripFinishSnapshot) => void;
  onBack: () => void;
}) {
  return (
    <GuidancePreview
      key={route.id}
      route={route}
      mapSource={mapSource}
      guides={guides}
      onBack={onBack}
      onEnd={onEnd}
    />
  );
}

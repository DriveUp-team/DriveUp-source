import { useEffect, useRef, useState } from "react";
import Mascot from "./Mascot";
import { LoadingStatus } from "./ui";
import "./GrowthPreview.css";

type Growth = {
  xp: number;
  level: number;
  avatar_stage: string;
  completed_sessions: number;
  achievements: string[];
  notice: string;
};
type Finished = Growth & { awarded_xp: number; already_completed: boolean };
type Authentication = "DEMO_ONLY" | "TEAM_PREVIEW_CODE" | "AUTHENTICATED_USER";
type Loaded = { owner: string; growth: Growth };

async function request<T>(
  path: string,
  user: string,
  signal?: AbortSignal,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/growth-preview-api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-Demo-User": user },
    signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`성장 서버 요청 실패 (${response.status})`);
  return response.json() as Promise<T>;
}

export default function GrowthPreview() {
  const [user, setUser] = useState("demo1");
  const [authentication, setAuthentication] = useState<Authentication | null>(
    null,
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [session, setSession] = useState<{ owner: string; id: string } | null>(
    null,
  );
  const [revision, setRevision] = useState(0);
  const inFlight = useRef(false);
  const growth = loaded?.owner === user ? loaded.growth : null;

  useEffect(() => {
    const controller = new AbortController();
    setLoaded(null);
    setSession(null);
    setMessage("");
    setError("");
    void (async () => {
      try {
        const health = await request<{ authentication: Authentication }>(
          "/health",
          user,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setAuthentication(health.authentication);
        const result = await request<Growth>(
          "/growth",
          user,
          controller.signal,
        );
        if (!controller.signal.aborted)
          setLoaded({ owner: user, growth: result });
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(
            reason instanceof Error ? reason.message : "성장 기록 조회 실패",
          );
        }
      }
    })();
    return () => controller.abort();
  }, [user, revision]);

  // Re-entering a tab or resuming the app reloads server state.
  useEffect(() => {
    function reload() {
      if (document.visibilityState === "visible" && !inFlight.current) {
        setRevision((value) => value + 1);
      }
    }
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", reload);
    return () => {
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", reload);
    };
  }, []);

  async function completeMock(repeat: boolean) {
    if (inFlight.current || authentication !== "DEMO_ONLY" || !growth) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      let id = session?.owner === user ? session.id : null;
      if (!repeat) {
        const route = await request<{
          mode: string;
          search_id: string;
          fastest_route_id: string | null;
        }>("/routes/analyze", user, undefined, {
          origin: { latitude: 37, longitude: 127 },
          destination: { latitude: 37.03, longitude: 127.03 },
        });
        if (route.mode !== "MOCK")
          throw new Error("MOCK 서버에서만 예시 종료를 확인할 수 있어요.");
        if (!route.search_id || !route.fastest_route_id)
          throw new Error("예시 경로를 만들 수 없어요.");
        const created = await request<{ session_id: string }>(
          "/sessions",
          user,
          undefined,
          {
            search_id: route.search_id,
            route_id: route.fastest_route_id,
          },
        );
        id = created.session_id;
        setSession({ owner: user, id });
      }
      if (!id) throw new Error("먼저 MOCK 완료를 확인하세요.");
      const result = await request<Finished>(
        `/sessions/${id}/finish`,
        user,
        undefined,
        {},
      );
      setLoaded({ owner: user, growth: result });
      setMessage(
        result.already_completed
          ? "같은 완료 재요청 · 추가 0 XP"
          : `MOCK 완료 기록 저장 · +${result.awarded_xp} XP`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "종료 확인 실패");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const milestones = [
    1,
    ...Array.from(
      {
        length: Math.max(
          2,
          Math.floor((growth?.completed_sessions ?? 0) / 5) + 1,
        ),
      },
      (_, index) => (index + 1) * 5,
    ),
  ];
  const thresholds = [0, 100, 250, 450];
  const lowerXp = growth ? thresholds[growth.level - 1] : 0;
  const nextXp = growth ? thresholds[growth.level] : undefined;

  return (
    <main className="growth-preview">
      <header className="gp-header">
        <a href="/">
          DriveUp <span>기존 앱 열기 ↗</span>
        </a>
        <span className="gp-label">성장 서버 연결</span>
      </header>
      <div className="gp-layout">
        <section className="gp-intro">
          <p className="gp-eyebrow">MY GROWTH</p>
          <h1>
            작은 도전이 쌓여,
            <br />한 단계 더.
          </h1>
          <p className="gp-description">
            서버에 저장된 경험치와 아바타,
            <br />
            나의 업적을 다시 불러와요.
          </p>
          <Mascot
            pose="growth"
            className="gp-mascot"
            alt="성장 기록을 보여주는 병아리"
          />
          <p className="gp-scope">
            {authentication === "AUTHENTICATED_USER"
              ? "서버 인증으로 확인한 사용자의 성장 기록"
              : "로컬 연습 사용자 기록 · 실제 회원 로그인 연결 전"}
          </p>
          {authentication === "DEMO_ONLY" && (
            <label className="gp-account">
              연습 사용자
              <select
                aria-label="연습 사용자"
                value={user}
                disabled={busy}
                onChange={(event) => setUser(event.target.value)}
              >
                <option value="demo1">연습 사용자 1</option>
                <option value="demo2">연습 사용자 2</option>
                <option value="demo3">연습 사용자 3</option>
              </select>
            </label>
          )}
        </section>
        <section className="gp-record" aria-label="성장 기록" aria-busy={busy}>
          {error && (
            <p className="gp-error" role="alert">
              {error}
            </p>
          )}
          {!growth ? (
            error ? <p role="status">성장 기록을 불러오지 못했어요.</p> :
              <LoadingStatus>성장 기록을 불러오는 중…</LoadingStatus>
          ) : (
            <>
              <div className="gp-level-heading">
                <div>
                  <p className="gp-eyebrow">현재 아바타</p>
                  <h2>
                    {growth.avatar_stage}
                    <span>{growth.xp} XP</span>
                  </h2>
                </div>
                <span className="gp-completions">
                  완료 <b>{growth.completed_sessions}</b>회
                </span>
              </div>
              <progress
                aria-label="다음 아바타까지 경험치"
                value={nextXp === undefined ? 1 : growth.xp - lowerXp}
                max={nextXp === undefined ? 1 : nextXp - lowerXp}
              />
              <p className="gp-progress-copy">
                {nextXp === undefined
                  ? `경험 아바타 · 누적 ${growth.xp} XP`
                  : `다음 아바타까지 ${nextXp - growth.xp} XP`}
              </p>
              <div className="gp-section-heading">
                <h3>차곡차곡, 나의 업적</h3>
              </div>
              <div className="gp-achievements">
                {milestones.map((count) => {
                  const title =
                    count === 1 ? "첫 이용 완료" : `이용 완료 ${count}회`;
                  const earned = growth.achievements.includes(title);
                  return (
                    <article
                      key={count}
                      className={`gp-achievement ${earned ? "is-earned" : ""}`}
                    >
                      <span className="gp-medal" aria-hidden>
                        {earned ? "★" : "☆"}
                      </span>
                      <div>
                        <h4>{title}</h4>
                        <p>목적지 부근에서 완료한 주행 기록</p>
                        <small>
                          {Math.min(growth.completed_sessions, count)} / {count}
                          회
                        </small>
                      </div>
                      <span className="gp-status">
                        {earned ? "달성" : "도전 중"}
                      </span>
                    </article>
                  );
                })}
              </div>
              {growth.achievements.includes("첫 경로 검색") && (
                <p className="gp-search-earned">✓ 첫 경로 검색 달성</p>
              )}
              {growth.completed_sessions === 0 && (
                <p className="gp-scope">아직 완료 업적이 없어요.</p>
              )}
            </>
          )}
          <div className="gp-controls">
            <button
              className="gp-primary"
              disabled={busy}
              onClick={() => setRevision((value) => value + 1)}
            >
              저장된 기록 다시 불러오기
            </button>
            {authentication === "DEMO_ONLY" && (
              <>
                <button
                  className="gp-secondary"
                  disabled={busy || !growth}
                  onClick={() => void completeMock(false)}
                >
                  MOCK 완료 확인 · 0 XP
                </button>
                <button
                  className="gp-secondary"
                  disabled={busy || !session || !growth}
                  onClick={() => void completeMock(true)}
                >
                  같은 완료 다시 보내기
                </button>
              </>
            )}
          </div>
          <p className="gp-message" role="status">
            {message || "경험치와 업적은 서버가 계산한 값으로 표시해요."}
          </p>
        </section>
      </div>
    </main>
  );
}

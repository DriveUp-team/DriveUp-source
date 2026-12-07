import { useEffect, useMemo, useRef, useState } from "react";
import { nativeRequest } from "../lib/native";
import NativeMap from "../components/NativeMap";
import ChickMarker from "../components/ChickMarker";
import LanePreparationPanel from "../components/LanePreparationPanel";
import { distanceText, minutesText } from "../lib/format";
import type { RouteCandidate } from "../types/driveUp";
import { advanceCameraHeading } from "./cameraFollow";
import { routeSample } from "./presentation";
import type { TripFinishSnapshot } from "../components/TripResult";
import { shortestRotation } from "../map/vehicleMotion";
import { useBackLayer } from "./useScreenBack";
import {
  parseGuidance,
  type LoadedGuidance,
  type GuidanceSnapshot,
} from "./nativeGuidance";
import "../preview/guidance-preview.css";
import "./native-guidance.css";
import { LoadingStatus } from "../components/ui";

/** The native selection owns positions/next-guide/TTS; React never infers arrival or turn text. */
export default function NativeGuidanceScreen({
  initial,
  selectedRoute,
  onBack,
  onEnd,
}: {
  initial: LoadedGuidance;
  selectedRoute: RouteCandidate;
  onBack: () => void;
  onEnd: (finish: TripFinishSnapshot) => void;
}) {
  const [state, setState] = useState<GuidanceSnapshot>(initial);
  const [openedAt] = useState(() => performance.now());
  const usedReplay = useRef(initial.location_source === "REPLAY");
  const finishIntent = useRef<TripFinishSnapshot | null>(null);
  const closed = useRef(false);
  const [finishError, setFinishError] = useState("");
  const latest = useRef<GuidanceSnapshot>(initial);
  const mounted = useRef(false);
  const disposal = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const closing = pendingAction === "close";
  // The header button is disabled while Android acknowledges an explicit finish.
  useBackLayer(closing ? () => {} : null);
  const busy = pendingAction !== null || Boolean(finishError);
  const commandPending = useRef<string | null>(null);
  const operation = useRef(0);
  const commandRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const failed = useRef(false);
  const [zoom, setZoom] = useState(18);
  const [headingUp, setHeadingUp] = useState(true);
  const [cameraHeading, setCameraHeading] = useState(0);
  const camera = useRef(0);
  const route = useMemo(
    () => ({
      ...selectedRoute,
      geometry: initial.geometry,
      distance_m: initial.distance_m,
      duration_sec: initial.duration_sec,
    }),
    [selectedRoute, initial],
  );
  const routes = useMemo(() => [route], [route]);
  const accept = (raw: unknown) => {
    const next = parseGuidance(raw, initial);
    if (mounted.current && next.sequence > latest.current.sequence) {
      if (next.location_source === "REPLAY") usedReplay.current = true;
      latest.current = next;
      setState(next);
    }
  };
  const fail = (e: unknown) => {
    if (!mounted.current) return;
    failed.current = true;
    setError(e instanceof Error ? e.message : "안내 연결을 확인하지 못했어요.");
    void nativeRequest("guidance.preview.pause", {
      token: initial.token,
    }).catch(() => {});
  };
  async function command(action: string, payload = {}) {
    if (finishIntent.current) return;
    if (commandPending.current) {
      if (action !== "pause" || commandPending.current === "pause") return;
      commandRequest.current?.abort();
    }
    if (action === "replay") usedReplay.current = true;
    commandPending.current = action;
    const generation = ++operation.current;
    const request = new AbortController();
    commandRequest.current = request;
    setPendingAction(action);
    if (["live", "replay", "pause"].includes(action)) {
      setState((value) => ({
        ...value,
        state: action === "pause" ? "PAUSED" : "UNCERTAIN",
        position: null,
        next_guide: null,
        progress: null,
        remaining_geometry_m: null,
        detail:
          action === "pause"
            ? "위치와 음성을 중지하고 있어요."
            : "새 위치 입력을 확인하고 있어요.",
      }));
    }
    try {
      const raw = await nativeRequest(
        "guidance.preview." + action,
        {
          token: initial.token,
          ...payload,
        },
        request.signal,
      );
      if (!mounted.current || generation !== operation.current) return;
      accept(raw);
      failed.current = false;
      setError("");
    } catch (e) {
      if (!request.signal.aborted && generation === operation.current) fail(e);
    } finally {
      if (commandRequest.current === request) {
        commandRequest.current = null;
        commandPending.current = null;
        if (mounted.current) setPendingAction(null);
      }
    }
  }
  async function finish() {
    if (closed.current || commandPending.current === "close") return;
    const current = latest.current;
    const uncertain = failed.current || Boolean(commandPending.current);
    finishIntent.current ??= {
      locationSource: current.location_source,
      progress: uncertain ? null : current.progress,
      elapsedSec: Math.floor((performance.now() - openedAt) / 1000),
      replayEndReached:
        !uncertain &&
        current.location_source === "REPLAY" &&
        current.state === "ENDED",
      usedReplay: usedReplay.current,
    };
    ++operation.current;
    commandRequest.current?.abort();
    commandRequest.current = null;
    commandPending.current = "close";
    setPendingAction("close");
    setFinishError("");
    let selfReportAvailable = false;
    try {
      const reply = (await nativeRequest("guidance.preview.close", {
        token: initial.token,
      })) as { closed?: boolean; self_report_available?: boolean } | null;
      if (reply?.closed !== true) throw Error("Close was not acknowledged");
      selfReportAvailable = reply.self_report_available === true;
    } catch {
      if (mounted.current) {
        commandPending.current = null;
        setPendingAction(null);
        setFinishError(
          "안내 종료를 확인하지 못했어요. 안내 종료를 다시 눌러 주세요.",
        );
      }
      return;
    }
    closed.current = true;
    if (mounted.current)
      onEnd({ ...finishIntent.current, selfReportAvailable });
  }
  useEffect(() => {
    clearTimeout(disposal.current);
    mounted.current = true;
    let polling = false;
    const controller = new AbortController();
    const poll = async () => {
      if (
        polling ||
        finishIntent.current ||
        commandPending.current ||
        failed.current ||
        document.hidden
      )
        return;
      polling = true;
      const generation = operation.current;
      try {
        const raw = await nativeRequest(
          "guidance.preview.status",
          { token: initial.token },
          controller.signal,
        );
        if (generation === operation.current) accept(raw);
      } catch (e) {
        if (!controller.signal.aborted && generation === operation.current)
          fail(e);
      } finally {
        polling = false;
      }
    };
    const pause = () => {
      if (finishIntent.current) return;
      // Hide instructions immediately; Android independently releases location and TTS.
      operation.current++;
      commandRequest.current?.abort();
      failed.current = true;
      setError(
        "위치와 음성을 중지했어요. 화면으로 돌아온 뒤 다시 확인해 주세요.",
      );
      void nativeRequest("guidance.preview.pause", {
        token: initial.token,
      }).catch(() => {});
    };
    const visibility = () => {
      if (document.hidden) {
        pause();
      }
    };
    const interval = setInterval(() => void poll(), 500);
    window.addEventListener("driveup-native-pause", pause);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      mounted.current = false;
      operation.current++;
      commandRequest.current?.abort();
      controller.abort();
      clearInterval(interval);
      window.removeEventListener("driveup-native-pause", pause);
      document.removeEventListener("visibilitychange", visibility);
      disposal.current = setTimeout(() => {
        if (closed.current) return;
        void nativeRequest("guidance.preview.close", {
          token: initial.token,
        }).catch(() => {});
      }, 0);
    };
  }, [initial.token]);
  const ending = closing || Boolean(finishError);
  const valid = !ending && !error && state.state === "RUNNING";
  const replayEnd =
    !error &&
    state.state === "ENDED" &&
    state.location_source === "REPLAY" &&
    state.progress === 1;
  const endpoint = useMemo(
    () => (replayEnd ? routeSample(initial.geometry, 1) : null),
    [replayEnd, initial.geometry],
  );
  const position = valid
    ? state.position
    : endpoint && { ...endpoint, moving: false };
  const heading = position?.heading ?? camera.current;
  useEffect(() => {
    let frame = 0,
      previous = performance.now();
    const tick = (now: number) => {
      const value = advanceCameraHeading(
        camera.current,
        heading,
        (now - previous) / 1000,
      );
      previous = now;
      camera.current = value;
      setCameraHeading(value);
      if (Math.abs(shortestRotation(value, heading) - value) > 0.01)
        frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [heading]);
  const next = valid ? state.next_guide : null;
  const title = error
    ? "안내 연결 확인 필요"
    : state.state === "READY"
      ? "안내 준비 완료"
      : state.state === "PAUSED"
        ? "위치·음성 중지"
        : state.state === "ENDED"
          ? "재생 경로 끝에 도착했어요"
          : state.state === "UNCERTAIN"
            ? "위치 확인 중"
            : (next?.text ?? "다음 안내 없음");
  const follow =
    position && state.progress !== null
      ? {
          ...position,
          heading: cameraHeading,
          zoom,
          headingUp: headingUp && position.heading !== null,
          progress: state.progress,
        }
      : undefined;
  return (
    <section
      className="guidance-preview guidance-preview--native connected-guidance"
      data-native-guidance={state.state}
    >
      <div className="guidance-top">
        <header className="guidance-preview-header">
          <button
            data-action="icon"
            disabled={closing}
            onClick={onBack}
            aria-label="경로 비교로 돌아가기"
          >
            ←
          </button>
          <div>
            <h1>선택 경로 안내 확인</h1>
            <p>
              {state.location_source === "LIVE"
                ? "실제 GPS · 경로 매칭 확인"
                : state.location_source === "REPLAY"
                  ? "저장 경로 · 가상 위치 재생"
                  : "저장된 선택 경로"}
            </p>
          </div>
          <button
            data-action={replayEnd ? "primary" : "secondary"}
            type="button"
            className="guidance-finish"
            disabled={closing}
            onClick={() => void finish()}
          >
            {closing ? "종료 중…" : "안내 종료"}
          </button>
        </header>
        {finishError && (
          <p className="connected-finish-error" role="alert">
            {finishError}
          </p>
        )}
        <section
          className={
            "guidance-state guidance-state--" + (valid ? "guiding" : "locating")
          }
          role="status"
        >
          <div>
            <h2>{ending ? "안내 종료 확인" : title}</h2>
            <p>
              {ending
                ? "위치 수신과 음성 안내 중지를 확인하고 있어요."
                : next
                  ? (next.distance_m < 1000
                      ? "약 " + Math.round(next.distance_m) + "m"
                      : distanceText(next.distance_m)) + " · 경로 좌표 기준"
                  : error ||
                    (replayEnd
                      ? "안내 종료를 누르면 주행 결과를 확인할 수 있어요."
                      : state.detail)}
            </p>
          </div>
        </section>
        <LanePreparationPanel
          routeId={initial.route_id}
          version={initial.route_version}
          guideId={next?.id ?? ""}
          active={Boolean(
            next &&
            next.distance_m <= 200 &&
            ![100, 101, 1000].includes(next.type),
          )}
        />
      </div>
      <div className="guidance-map-wrap">
        <NativeMap
          origin={null}
          destination={null}
          routes={routes}
          source="REAL"
          selectedRouteId={route.id}
          navigation
          follow={follow}
        />
        {position && (
          <div className="guidance-centered-chick">
            <ChickMarker
              heading={
                headingUp && position.heading !== null
                  ? cameraHeading
                  : (position.heading ?? 0)
              }
              cameraBearing={
                headingUp && position.heading !== null ? cameraHeading : 0
              }
              moving={position.moving}
              uncertain={position.heading === null}
              size={50}
            />
          </div>
        )}
      </div>
      <div className="guidance-controls">
        <div className="guidance-summary">
          <div>
            <strong>
              {valid || replayEnd
                ? distanceText(state.remaining_geometry_m)
                : "—"}
            </strong>
            <span>남은 경로 좌표 거리 · 남은 시간 확인 전</span>
          </div>
          <span>
            {distanceText(initial.distance_m)}
            <br />
            {minutesText(initial.duration_sec)} · 저장 당시 전체
          </span>
        </div>
        <p className="connected-voice">
          {state.location_source === "LIVE"
            ? "실제 위치 확인 중에는 자동 음성을 사용하지 않아요."
            : state.voice.status}
        </p>
        <div className="connected-actions">
          <button
            data-action={replayEnd ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => void command("replay")}
          >
            저장 안내 재생
          </button>
          <button
            data-action="secondary"
            disabled={busy || !initial.live_available}
            onClick={() => void command("live")}
          >
            실제 위치 확인
          </button>
          <button
            data-action="secondary"
            disabled={
              pendingAction === "pause" || closing || Boolean(finishError)
            }
            onClick={() => void command("pause")}
          >
            중지
          </button>
          <button
            data-action="chip"
            disabled={busy || state.location_source !== "REPLAY"}
            aria-pressed={state.voice.muted}
            onClick={() => void command("mute", { muted: !state.voice.muted })}
          >
            {state.voice.muted ? "음소거 해제" : "음소거"}
          </button>
        </div>
        {busy && (
          <LoadingStatus>요청을 처리하고 있어요…</LoadingStatus>
        )}
        {error && (
          <button
            data-action="secondary"
            className="native-action"
            disabled={busy}
            onClick={() => void command("status")}
          >
            연결 다시 확인
          </button>
        )}
        <div className="guidance-camera-controls">
          <button
            data-action="icon"
            aria-label="지도 축소"
            disabled={zoom === 17}
            onClick={() => setZoom((n) => Math.max(17, n - 1))}
          >
            −
          </button>
          <button
            data-action="chip"
            aria-pressed={headingUp}
            onClick={() => setHeadingUp((v) => !v)}
          >
            {headingUp ? "↑ 진행 방향" : "N 북쪽 고정"}
          </button>
          <button
            data-action="icon"
            aria-label="지도 확대"
            disabled={zoom === 19}
            onClick={() => setZoom((n) => Math.min(19, n + 1))}
          >
            ＋
          </button>
        </div>
        <p className="connected-boundary">
          안내 종료를 누르면 위치와 음성을 중지하고 주행 결과를 표시해요.
        </p>
      </div>
    </section>
  );
}

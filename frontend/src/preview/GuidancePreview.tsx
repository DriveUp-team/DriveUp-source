import { useEffect, useMemo, useRef, useState } from "react";
import ChickMarker from "../components/ChickMarker";
import GuidanceStatusPanel from "../components/GuidanceStatusPanel";
import { routeSample, type GuidanceStatus } from "../navigation/presentation";
import { distanceText, minutesText } from "../lib/format";
import type { LatLng, RouteCandidate } from "../types/driveUp";
import type { TripFinishSnapshot } from "../components/TripResult";
import { validPoint } from "../map/geometry";
import NativeMap from "../components/NativeMap";
import WebKakaoMap from "../components/WebKakaoMap";
import { isNativeApp } from "../lib/native";
import { advanceCameraHeading } from "../navigation/cameraFollow";
import { normalizeHeading, shortestRotation } from "../map/vehicleMotion";
import "./guidance-preview.css";

const stateLabels: [GuidanceStatus, string][] = [
  ["guiding", "안내 중"],
  ["locating", "위치 확인"],
  ["rerouting", "재탐색"],
  ["offline", "연결 실패"],
  ["arrived", "도착"],
];
// Only used when there is no supplied road geometry, explicitly labeled as an example.
const examplePoints: LatLng[] = [
  { latitude: 0, longitude: 0 },
  { latitude: 0.004, longitude: 0 },
  { latitude: 0.004, longitude: 0.003 },
  { latitude: 0.007, longitude: 0.006 },
  { latitude: 0.01, longitude: 0.006 },
];

export type StoredReplayGuide = { text: string; route_distance_m: number };

function ReplayPlaceholder({
  progress,
  moving,
  uncertain,
}: {
  progress: number;
  moving: boolean;
  uncertain: boolean;
}) {
  return (
    <div className="guidance-map-placeholder">
      <div
        className="guidance-preview-chick"
        data-testid="guidance-position"
        data-progress={progress}
      >
        <ChickMarker
          heading={0}
          cameraBearing={0}
          moving={moving}
          uncertain={uncertain}
          size={50}
        />
      </div>
      <div className="guidance-placeholder-copy">
        <strong>안내 화면 미리보기</strong>
        <p>브라우저에서는 지도 없이 재생 화면을 확인할 수 있어요.</p>
      </div>
    </div>
  );
}

/** Test controls feed presentation state only; no session, location or reward API. */
export default function GuidancePreview({
  route,
  mapSource,
  guides,
  onBack,
  onEnd,
}: {
  route: RouteCandidate;
  mapSource?: string;
  guides?: readonly StoredReplayGuide[];
  onBack: () => void;
  onEnd: (finish: TripFinishSnapshot) => void;
}) {
  const [openedAt] = useState(() => performance.now());
  const ending = useRef(false);
  const [status, setStatus] = useState<GuidanceStatus>("guiding");
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(!document.hidden);
  const [zoom, setZoom] = useState(18);
  const [headingUp, setHeadingUp] = useState(true);
  const actual = Boolean(
    route.geometry &&
    route.geometry.length >= 2 &&
    route.geometry.every(validPoint),
  );
  const points = actual ? route.geometry! : examplePoints;
  const native = isNativeApp() && actual;
  const stored = Boolean(guides?.length);
  const webRoadMap = stored && actual && mapSource === "REAL" && !native;
  // This is a replay position on the planned route, never a GPS match or live distance.
  const replayDistance = progress * (route.distance_m ?? 0);
  const nextStoredGuide =
    guides?.find((guide) => guide.route_distance_m >= replayDistance) ??
    guides?.at(-1);
  const nextVirtualDistance = Math.max(
    0,
    (nextStoredGuide?.route_distance_m ?? replayDistance) - replayDistance,
  );
  const sample = routeSample(points, progress);
  const nativeRoutes = useMemo(() => [route], [route]);
  const [cameraHeading, setCameraHeading] = useState(
    () => routeSample(points, 0)?.heading ?? 0,
  );
  const cameraHeadingRef = useRef(cameraHeading);
  const travelHeading = sample?.heading ?? 0;
  useEffect(() => {
    if (!native) return;
    let frame = 0,
      previous = performance.now();
    const tick = (now: number) => {
      const next = advanceCameraHeading(
        cameraHeadingRef.current,
        travelHeading,
        (now - previous) / 1000,
      );
      previous = now;
      cameraHeadingRef.current = next;
      setCameraHeading(next);
      if (Math.abs(shortestRotation(next, travelHeading) - next) > 0.01)
        frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [native, travelHeading]);
  const moving = playing && visible && status === "guiding" && progress < 1;
  useEffect(() => {
    const update = () => {
      setVisible(!document.hidden);
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", update);
    const pause = () => setPlaying(false);
    window.addEventListener("driveup-native-pause", pause);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("driveup-native-pause", pause);
    };
  }, []);
  useEffect(() => {
    setStatus("guiding");
    setPlaying(false);
    setProgress(0);
  }, [route.id]);
  useEffect(() => {
    if (!moving) return;
    let frame = 0,
      last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      setProgress((p) => Math.min(1, p + dt / (actual ? 120 : 30)));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [moving, actual]);
  useEffect(() => {
    if (progress >= 1) {
      setPlaying(false);
      setStatus("arrived");
    }
  }, [progress]);
  function changeStatus(next: GuidanceStatus) {
    setPlaying(false);
    setStatus(next);
    if (next === "arrived") setProgress(1);
    else if (progress >= 1) setProgress(0);
  }
  function toggleReplay() {
    if (status === "arrived" || progress >= 1) {
      setProgress(0);
      setStatus("guiding");
      setPlaying(true);
      return;
    }
    setPlaying((value) => !value);
  }
  function finish() {
    if (ending.current) return;
    ending.current = true;
    setPlaying(false);
    onEnd({
      locationSource: "REPLAY",
      progress,
      elapsedSec: Math.floor((performance.now() - openedAt) / 1000),
      replayEndReached: progress >= 1,
      usedReplay: true,
    });
  }
  const scenarios = (
    <fieldset className="guidance-scenarios">
      <legend>상태 미리보기</legend>
      {stateLabels.map(([value, label]) => (
        <button
          data-action="chip"
          key={value}
          aria-pressed={status === value}
          onClick={() => changeStatus(value)}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
  return (
    <section
      className={`guidance-preview ${native ? "guidance-preview--native" : "guidance-preview--web"}`}
      data-route-preview-id={route.id}
    >
      <div className="guidance-top">
        <header className="guidance-preview-header">
          <button
            data-action="icon"
            onClick={onBack}
            aria-label="경로 비교로 돌아가기"
          >
            ←
          </button>
          <div>
            <h1>
              {native || stored ? "저장 경로 재생" : "안내 화면 미리보기"}
            </h1>
            <p>
              {native
                ? "REPLAY · 가상 위치 · 음성 미연결"
                : "가상 이동 · GPS·음성 미연결"}
            </p>
          </div>
          <button
            data-action={status === "arrived" ? "primary" : "secondary"}
            type="button"
            className="guidance-finish"
            onClick={finish}
          >
            안내 종료
          </button>
        </header>
        {stored ? (
          <section
            className={`guidance-state guidance-state--${status}`}
            role="status"
            aria-live="polite"
            data-guidance-state={status}
          >
            <span aria-hidden="true" className="guidance-state-icon">
              {progress >= 1 ? "✓" : "↗"}
            </span>
            <div>
              <p>저장 경로 재생 안내</p>
              <h2>
                {progress >= 1
                  ? "가상 이동이 끝났어요"
                  : (nextStoredGuide?.text ??
                    "저장된 안내를 확인하지 못했어요")}
              </h2>
              <p>
                {progress >= 1
                  ? "안내 종료를 누르면 재생 결과를 확인할 수 있어요."
                  : `가상 재생 위치 기준 다음 안내까지 ${nextVirtualDistance < 1000 ? `${Math.ceil(nextVirtualDistance)}m` : distanceText(nextVirtualDistance)}`}
              </p>
            </div>
          </section>
        ) : (
          <GuidanceStatusPanel
            status={status}
            onRetry={() => changeStatus("locating")}
          />
        )}
      </div>
      <div className="guidance-map-wrap">
        {native && sample ? (
          <>
            <NativeMap
              origin={null}
              destination={null}
              routes={nativeRoutes}
              source="REPLAY"
              selectedRouteId={route.id}
              follow={{
                ...sample,
                heading: normalizeHeading(cameraHeading),
                zoom,
                headingUp,
                progress,
              }}
            />
            <div
              className="guidance-centered-chick"
              data-testid="guidance-position"
              data-progress={progress}
              data-camera-heading={cameraHeading}
              data-travel-heading={travelHeading}
            >
              <ChickMarker
                heading={headingUp ? cameraHeading : sample.heading}
                cameraBearing={headingUp ? cameraHeading : 0}
                moving={moving}
                uncertain={status === "locating" || status === "offline"}
                size={50}
              />
            </div>
          </>
        ) : webRoadMap ? (
          <div
            className="min-h-0 overflow-hidden rounded-[20px]"
            data-testid="member-replay-map"
          >
            <WebKakaoMap
              navigation
              origin={null}
              destination={null}
              routes={nativeRoutes}
              source="REAL"
              selectedRouteId={route.id}
            />
          </div>
        ) : (
          <ReplayPlaceholder
            progress={progress}
            moving={moving}
            uncertain={status === "locating" || status === "offline"}
          />
        )}
        <span className="guidance-source">
          {native
            ? "카카오 지도 · 저장 경로 REPLAY"
            : webRoadMap
              ? "경로 전체 지도 · 가상 재생 · 실제 위치 추적 아님"
              : `${mapSource === "REAL" || mapSource === "REPLAY" ? "저장 경로" : "예시 경로"} · 지도 미연결`}
        </span>
      </div>
      <div className="guidance-controls">
        <div className="guidance-summary">
          <div>
            <strong>{minutesText(route.duration_sec)}</strong>
            <span>{distanceText(route.distance_m)} · 전체 경로</span>
          </div>
          <button
            data-action={status === "arrived" ? "secondary" : "primary"}
            className="guidance-play"
            disabled={status !== "guiding" && status !== "arrived"}
            onClick={toggleReplay}
          >
            {status === "arrived"
              ? "처음부터 다시 재생"
              : playing
                ? "일시정지"
                : "가상 이동 재생"}
          </button>
        </div>
        <label className="guidance-progress">
          재생 위치 <span>{Math.round(progress * 100)}%</span>
          <input
            aria-label="재생 위치"
            type="range"
            min="0"
            max="100"
            value={progress * 100}
            onChange={(e) => {
              setPlaying(false);
              setProgress(Number(e.target.value) / 100);
              setStatus("guiding");
            }}
          />
        </label>
        {native && (
          <div className="guidance-camera-controls">
            <button
              data-action="icon"
              onClick={() => setZoom((v) => Math.max(17, v - 1))}
              disabled={zoom === 17}
              aria-label="지도 축소"
            >
              −
            </button>
            <button
              data-action="chip"
              onClick={() => setHeadingUp((v) => !v)}
              aria-pressed={headingUp}
            >
              {headingUp ? "↑ 진행 방향" : "N 북쪽 고정"}
            </button>
            <button
              data-action="icon"
              onClick={() => setZoom((v) => Math.min(19, v + 1))}
              disabled={zoom === 19}
              aria-label="지도 확대"
            >
              ＋
            </button>
          </div>
        )}
        {!stored && (
          <details className="guidance-test-controls">
            <summary data-action="quiet">시연 상태 설정</summary>
            {scenarios}
          </details>
        )}
      </div>
    </section>
  );
}

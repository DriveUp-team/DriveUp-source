import { useEffect, useRef, useState } from "react";
import VehicleMarker from "../components/VehicleMarker";
import { Button } from "../components/ui";
import {
  bearingBetween,
  nextVehiclePose,
  type VehiclePose,
} from "../map/vehicleMotion";
import "./vehicle-heading.css";

// Screen-space design trajectory. These are not surveyed road or GPS coordinates.
const points = [
  [100, 590],
  [100, 455],
  [265, 455],
  [265, 280],
  [465, 280],
  [465, 130],
  [640, 130],
  [640, 425],
];
const lengths = points
  .slice(1)
  .map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
const total = lengths.reduce((a, b) => a + b, 0);
const routePath = points
  .map((p, i) => `${i ? "L" : "M"}${p.join(" ")}`)
  .join(" ");
const asFix = (x: number, y: number) => ({
  latitude: 37.57 - y / 100000,
  longitude: 126.97 + x / 80000,
});

function positionAt(progress: number) {
  let left = Math.max(0, Math.min(1, progress)) * total;
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const t = Math.min(1, left / lengths[i]);
      const [a, b] = [points[i], points[i + 1]];
      return {
        x: a[0] + (b[0] - a[0]) * t,
        y: a[1] + (b[1] - a[1]) * t,
        heading: bearingBetween(
          asFix(...(a as [number, number])),
          asFix(...(b as [number, number])),
        ),
        segment: i,
      };
    }
    left -= lengths[i];
  }
  throw Error("No preview trajectory");
}

export default function VehicleHeadingPreview() {
  const [progress, setProgress] = useState(0.08);
  const [playing, setPlaying] = useState(false);
  const [camera, setCamera] = useState<"north" | "heading">("north");
  const [lost, setLost] = useState(false);
  const [manual, setManual] = useState<number | null>(null);
  const [pose, setPose] = useState<VehiclePose | null>(null);
  const previous = useRef<VehiclePose | null>(null);
  const sequence = useRef(Date.now());
  const p = positionAt(progress);

  useEffect(() => {
    if (!playing || lost) return;
    let frame = 0,
      last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      setProgress((v) => Math.min(1, v + dt / 38));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, lost]);

  useEffect(() => {
    if (progress >= 1) setPlaying(false);
  }, [progress]);
  useEffect(() => {
    if (lost) return;
    const timestamp = Math.max(Date.now(), sequence.current + 1);
    sequence.current = timestamp;
    const next = nextVehiclePose(
      previous.current,
      {
        ...asFix(p.x, p.y),
        timestamp,
        accuracyM: 6,
        speedMps: manual === null ? 8 : 1,
        bearingDeg: manual ?? p.heading,
        source: "REPLAY",
      },
      timestamp,
    );
    if (next) {
      previous.current = next;
      setPose(next);
    }
  }, [p.x, p.y, p.heading, manual, lost]);

  const angle = pose?.rotationDeg ?? 0;
  const activeHeading = Math.round(pose?.bearingDeg ?? 0);
  const mapTransform =
    camera === "heading"
      ? `translate(380 380) rotate(${-angle}) translate(${-p.x} ${-p.y})`
      : "translate(0 0)";
  const remaining = Math.round((1 - progress) * 1240);
  const seek = (value: number) => {
    setProgress(value);
    setManual(null);
  };

  return (
    <main className="vehicle-preview">
      <div className="vehicle-preview__intro">
        <div className="vehicle-controller">
          <h2>미리보기 설정</h2>
          <div className="vehicle-controls-row">
            <Button
              onClick={() => {
                if (progress >= 1) seek(0);
                setPlaying((v) => !v);
                setManual(null);
              }}
              disabled={lost}
            >
              {playing ? "일시정지" : "경로 재생"}
            </Button>
            <Button
              variant="light"
              onClick={() => {
                setPlaying(false);
                seek(0.08);
                setLost(false);
              }}
            >
              처음으로
            </Button>
          </div>
          <label className="vehicle-range">
            이동 위치 <span>{Math.round(progress * 100)}%</span>
            <input
              aria-label="이동 위치"
              type="range"
              min="0"
              max="1000"
              value={progress * 1000}
              disabled={lost}
              onChange={(e) => {
                setPlaying(false);
                seek(Number(e.target.value) / 1000);
              }}
            />
          </label>
          <label className="vehicle-range">
            병아리 방향 <span>{activeHeading}°</span>
            <input
              aria-label="병아리 방향"
              type="range"
              min="0"
              max="359"
              value={activeHeading}
              disabled={lost}
              onChange={(e) => {
                setPlaying(false);
                setManual(Number(e.target.value));
              }}
            />
          </label>
          <div
            className="vehicle-direction-presets"
            aria-label="방향 빠른 선택"
          >
            {[0, 45, 90, 135, 180, 225, 270, 315].map((n) => (
              <button
                data-action="chip"
                key={n}
                aria-pressed={manual === n}
                onClick={() => {
                  setPlaying(false);
                  setManual(n);
                }}
                disabled={lost}
              >
                {n}°
              </button>
            ))}
          </div>
          <fieldset className="vehicle-camera">
            <legend>지도 방향</legend>
            <button
              data-action="chip"
              aria-pressed={camera === "north"}
              onClick={() => setCamera("north")}
            >
              북쪽 고정
            </button>
            <button
              data-action="chip"
              aria-pressed={camera === "heading"}
              onClick={() => setCamera("heading")}
            >
              진행 방향 따라가기
            </button>
          </fieldset>
          <button
            data-action="quiet"
            className="vehicle-loss-button"
            aria-pressed={lost}
            onClick={() => {
              setLost((v) => !v);
              setPlaying(false);
            }}
          >
            {lost ? "위치 다시 받기" : "위치 수신이 끊기면?"}
          </button>
          <p className="vehicle-preview__note">
            디자인 확인용 가상 위치입니다. 실제 GPS·교통·음성 안내와 주행 기록은
            사용하지 않습니다.
          </p>
        </div>
      </div>

      <section className="vehicle-phone" aria-label="병아리 방향 안내 시안">
        <header className="vehicle-phone__status">
          <span>9:41</span>
          <span>DriveUp</span>
          <span>▰</span>
        </header>
        <div className="vehicle-phone__header">
          <a
            href="./handoff-routes.html?native=1"
            data-action="icon"
            aria-label="경로 비교로 돌아가기"
          >
            ←
          </a>
          <strong>길안내 미리보기</strong>
          <span>재생 위치</span>
        </div>
        <div
          className={`vehicle-turn${lost ? " vehicle-turn--uncertain" : ""}`}
          role="status"
        >
          <span className="vehicle-turn__arrow">
            {lost ? "◎" : p.segment % 2 ? "↰" : "↱"}
          </span>
          <div>
            <small>
              {lost ? "최근 위치를 확인하고 있어요" : "200m 앞에서 · 예시"}
            </small>
            <strong>
              {lost
                ? "위치 확인 필요"
                : p.segment % 2
                  ? "좌회전하세요"
                  : "우회전하세요"}
            </strong>
          </div>
        </div>
        <div className="vehicle-map" data-camera={camera}>
          <svg
            className="vehicle-map__drawing"
            viewBox="0 0 760 720"
            aria-label="가상 경로와 병아리 위치"
          >
            <defs>
              <pattern
                id="vehicle-streets"
                width="92"
                height="92"
                patternUnits="userSpaceOnUse"
              >
                <rect width="92" height="92" fill="#eef0e9" />
                <path d="M0 0H92M0 0V92" stroke="white" strokeWidth="14" />
              </pattern>
            </defs>
            <g className="vehicle-map__world" transform={mapTransform}>
              <rect
                x="-1000"
                y="-1000"
                width="2760"
                height="2720"
                fill="url(#vehicle-streets)"
              />
              <path
                d="M-100 670Q200 540 430 670T900 640V1000H-100Z"
                fill="#d1e6ee"
              />
              <rect
                x="145"
                y="145"
                width="94"
                height="90"
                rx="24"
                fill="#deead3"
              />
              <rect
                x="335"
                y="355"
                width="82"
                height="76"
                rx="20"
                fill="#deead3"
              />
              <path
                d={routePath}
                fill="none"
                stroke="white"
                strokeWidth="22"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d={routePath}
                fill="none"
                stroke="#4277db"
                strokeWidth="12"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle
                cx="100"
                cy="590"
                r="14"
                fill="white"
                stroke="#292d35"
                strokeWidth="5"
              />
              <circle
                cx="640"
                cy="425"
                r="14"
                fill="#292d35"
                stroke="white"
                strokeWidth="5"
              />
              <foreignObject
                x={p.x - 112}
                y={p.y - 112}
                width="224"
                height="224"
                overflow="visible"
                data-testid="vehicle-position"
                data-x={p.x}
                data-y={p.y}
              >
                <div
                  style={{ transform: "scale(2)", transformOrigin: "top left" }}
                >
                  <VehicleMarker
                    rotationDeg={angle}
                    cameraBearing={camera === "heading" ? angle : 0}
                    moving={playing && !lost}
                    uncertain={lost}
                  />
                </div>
              </foreignObject>
            </g>
          </svg>
          <span className="vehicle-map__tag">예시 지도 · 실제 도로 아님</span>
          <span
            className="vehicle-compass"
            style={{
              transform: `rotate(${camera === "heading" ? -angle : 0}deg)`,
            }}
          >
            N ↑
          </span>
          <div className="vehicle-map__detail">
            <span>
              진행 방향 <strong>{activeHeading}°</strong>
            </span>
            <span>
              {lost
                ? "위치 보류"
                : playing
                  ? "위치 재생 중"
                  : "미리보기 일시정지"}
            </span>
          </div>
        </div>
        <footer className="vehicle-arrival">
          <div>
            <span>경복궁 방면 · 예시 목적지</span>
            <strong>
              {remaining.toLocaleString()}m <small>남음</small>
            </strong>
          </div>
          <button
            data-action="secondary"
            onClick={() => {
              setPlaying(false);
              seek(0.08);
            }}
          >
            미리보기 종료
          </button>
        </footer>
      </section>
    </main>
  );
}

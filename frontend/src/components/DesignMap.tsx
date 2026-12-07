import { isNativeApp } from "../lib/native";
import NativeMap from "./NativeMap";
import WebKakaoMap from "./WebKakaoMap";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MapViewProps } from "../map/types";
import { createCurrentLocationMarker } from "../map/currentLocationMarker";
import { guidanceTrafficColors } from "../map/traffic";
import { routePresentation } from "../map/routePresentation";
import { finishCenterY, finishChecks, finishFlag, finishPole, startArrow } from "../map/endpointMarkers";
import "./endpoint-markers.css";
import {
  designPointOf,
  designRoutePoints,
  toPathD,
  WORLD,
  type Pt,
} from "../map/designLayout";

type View = { cx: number; cy: number; scale: number }; // scale = 화면 1px 당 SVG 단위

// 지도 위 오버레이(라벨·조작 버튼·모바일 하단 시트)에 가리지 않도록 남기는 여백(px)
// 오른쪽은 조작 버튼(44px)+표식 라벨 절반, 왼쪽은 표식 라벨 절반을 고려한다
const PAD = { top: 104, right: 100, bottom: 64, left: 44 };
const FIT_MARGIN = 0.85; // 전체 보기 시 경로가 가장자리까지 꽉 차지 않게 남기는 비율
const ZOOM_STEP = 1.5;

/** 디자인용 지도. 실제 지도 API 연동 전 자리표시이며 MapViewProps 를 구현한다. */
function DesignMap({
  origin,
  homeLocation,
  focusDestination,
  destination,
  routes,
  navigation,
  comparison,
  onlySelectedRoute,
  showAllRoutes,
  selectedRouteId,
  onSelectRoute,
}: MapViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const o = origin ? designPointOf(origin) : null;
  const d = destination ? designPointOf(destination) : null;
  const drawn = useMemo(
    () =>
      o && d
        ? routes.map((r, i) => ({ id: r.id, pts: designRoutePoints(o, d, i) }))
        : [],
    [o?.x, o?.y, d?.x, d?.y, routes],
  );

  // 확대 한계: 지도 전체가 들어오는 배율 ~ 그 1/4
  const maxScale =
    size.w && size.h
      ? Math.max(WORLD.width / size.w, WORLD.height / size.h) *
        (comparison ? 1.75 : 1)
      : 1;
  const minScale = maxScale / 4;

  const fitView = useCallback((): View => {
    const pts: Pt[] = [
      ...(o ? [o] : []),
      ...(d ? [d] : []),
      ...drawn.flatMap((r) => r.pts),
    ];
    if (!size.w || !size.h || pts.length === 0)
      return { cx: WORLD.width / 2, cy: WORLD.height / 2, scale: maxScale };
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const [x0, x1, y0, y1] = [
      Math.min(...xs),
      Math.max(...xs),
      Math.min(...ys),
      Math.max(...ys),
    ];
    const padding = comparison
      ? {
          top: Math.min(73, size.h * 0.29),
          right: 68,
          bottom: Math.min(62, size.h * 0.28),
          left: 34,
        }
      : PAD;
    const availW = Math.max(
      40,
      (size.w - padding.left - padding.right) * FIT_MARGIN,
    );
    const availH = Math.max(
      40,
      (size.h - padding.top - padding.bottom) * FIT_MARGIN,
    );
    const scale = Math.min(
      maxScale,
      Math.max(minScale, (x1 - x0) / availW, (y1 - y0) / availH),
    );
    // 여백이 비대칭이므로 중심을 보정한다
    const cx = (x0 + x1) / 2 + ((padding.right - padding.left) / 2) * scale;
    const cy = (y0 + y1) / 2 + ((padding.bottom - padding.top) / 2) * scale;
    return { cx, cy, scale };
  }, [
    o?.x,
    o?.y,
    d?.x,
    d?.y,
    drawn,
    size.w,
    size.h,
    maxScale,
    minScale,
    comparison,
  ]);

  const [view, setView] = useState<View | null>(null);
  const previousView = useRef({ comparison, drawn, selectedRouteId, onlySelectedRoute });
  useEffect(() => {
    const previous = previousView.current;
    previousView.current = { comparison, drawn, selectedRouteId, onlySelectedRoute };
    if (
      comparison && previous.comparison && previous.drawn === drawn &&
      (selectedRouteId ||
        (previous.onlySelectedRoute && onlySelectedRoute))
    ) return;
    setView(fitView());
  }, [comparison, drawn, fitView, onlySelectedRoute, selectedRouteId]);

  const v = view ?? fitView();
  const atMin = v.scale <= minScale * 1.001;
  const atMax = v.scale >= maxScale * 0.999;
  const zoom = (f: number) =>
    setView({
      ...v,
      scale: Math.min(maxScale, Math.max(minScale, v.scale * f)),
    });

  const vbW = (size.w || WORLD.width) * v.scale;
  const vbH = (size.h || WORLD.height) * v.scale;
  const viewBox = `${v.cx - vbW / 2} ${v.cy - vbH / 2} ${vbW} ${vbH}`;
  const k = v.scale; // px → SVG 단위 (표식·선 굵기를 화면 기준 일정하게 유지)
  const displayed = onlySelectedRoute && selectedRouteId
    ? drawn.filter((route) => route.id === selectedRouteId)
    : drawn;
  const focus = comparison && !showAllRoutes ? selectedRouteId : null;
  const ordered = [...displayed].sort(
    (a, b) =>
      Number(a.id === selectedRouteId) - Number(b.id === selectedRouteId),
  );
  const initial = (drawn.find(({ id }) => id === selectedRouteId) ?? drawn[0])?.pts;
  const next = initial && initial.find((point) => point.x !== initial[0].x || point.y !== initial[0].y);
  const originHeading = origin?.deviceHeading ?? (initial && next
    ? Math.atan2(next.x - initial[0].x, initial[0].y - next.y) * 180 / Math.PI
    : 0);

  const controls = [
    {
      label: "확대",
      icon: "+",
      onClick: () => zoom(1 / ZOOM_STEP),
      disabled: atMin,
      why: "가장 크게 확대했어요",
    },
    {
      label: "축소",
      icon: "−",
      onClick: () => zoom(ZOOM_STEP),
      disabled: atMax,
      why: "지도 전체가 보이고 있어요",
    },
    {
      label: "경로 전체 보기",
      icon: "◎",
      onClick: () => setView(fitView()),
      disabled: false,
      why: "",
    },
  ];

  return (
    <div
      ref={boxRef}
      className="relative h-full w-full overflow-hidden bg-[#eff0e9]"
    >
      <svg
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 h-full w-full"
        role="img"
        aria-label="디자인용 예시 지도"
      >
        {/* 축소해도 빈 곳이 보이지 않게 배경을 넉넉히 그린다 */}
        <path
          d="M-800 520 C200 470 330 560 520 500 S760 520 1600 520 L1600 1400 L-800 1400Z"
          fill="#d5e8f2"
        />
        {[-140, -40, 60, 160, 260, 360, 470, 680, 800].map((y) => (
          <line
            key={y}
            x1="-800"
            x2="1600"
            y1={y}
            y2={y + 20}
            stroke="#fff"
            strokeWidth="9"
          />
        ))}
        {[-370, -220, -70, 80, 230, 380, 540, 690, 840, 990].map((x) => (
          <line
            key={x}
            y1="-800"
            y2="1400"
            x1={x}
            x2={x - 30}
            stroke="#fff"
            strokeWidth="9"
          />
        ))}
        <rect x="430" y="80" width="110" height="70" rx="14" fill="#dde9d5" />
        <rect x="40" y="250" width="90" height="80" rx="14" fill="#dde9d5" />
        {ordered.map((r) => {
          const sel = r.id === selectedRouteId;
          const guidanceRoute = navigation && sel;
          const path = toPathD(r.pts);
          const identity = comparison ? routePresentation(routes, r.id) : null;
          const dimmed = focus !== null && r.id !== focus;
          return (
            <g
              key={r.id}
              data-route-id={r.id}
              opacity={dimmed ? 0.38 : 1}
              onClick={() => onSelectRoute?.(r.id)}
              className={onSelectRoute ? "cursor-pointer" : ""}
            >
              <path
                d={path}
                fill="none"
                stroke="transparent"
                strokeWidth={28 * k}
              />
              <path
                d={path}
                fill="none"
                stroke="#fff"
                strokeWidth={(guidanceRoute ? 24 : comparison ? (dimmed ? 5 : 10) : sel ? 12 : 8) * k}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={path}
                fill="none"
                stroke={guidanceRoute ? guidanceTrafficColors.unknown : identity?.color ?? (sel ? "#4277db" : "#8e9daa")}
                strokeWidth={(guidanceRoute ? 14 : comparison ? (dimmed ? 3 : 8) : sel ? 7 : 4) * k}
                strokeDasharray={
                  sel || comparison ? undefined : `${2 * k} ${8 * k}`
                }
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          );
        })}
        {o && !navigation && (homeLocation
          ? <HomePosition p={o} k={k} heading={origin?.deviceHeading} />
          : <Marker p={o} k={k * (comparison ? 2 : 1)} heading={originHeading}
              color={focus ? routePresentation(routes, focus).color : undefined} />)}
        {d && <Marker p={d} k={k * (comparison || navigation || focusDestination ? 2 : 1)} />}
      </svg>
      <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1">
        <span className="rounded-pill bg-ink/90 px-3 py-1.5 text-[13px] font-semibold text-mist">
          디자인용 지도 · 실제 지도 아님
        </span>
      </div>
      <div
        className="absolute right-3 top-3 flex flex-col gap-2"
        role="group"
        aria-label="지도 조작"
      >
        {controls.map((c) => (
          <button
            data-action="icon"
            key={c.label}
            type="button"
            aria-label={c.disabled ? `${c.label} (${c.why})` : c.label}
            title={c.disabled ? c.why : c.label}
            onClick={c.onClick}
            disabled={c.disabled}
            className="grid size-11 place-items-center rounded-full bg-white text-[20px] font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,.25)] disabled:cursor-not-allowed disabled:text-[#b5b3b3]"
          >
            {c.icon}
          </button>
        ))}
      </div>
    </div>
  );
}

function HomePosition({ p, k, heading }: { p: Pt; k: number; heading?: number }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    host.current?.replaceChildren(createCurrentLocationMarker({ heading }));
  }, [heading]);
  return (
    <g data-marker="현재 위치" transform={`translate(${p.x} ${p.y}) scale(${k})`} pointerEvents="none">
      <foreignObject x={-32} y={-32} width={64} height={64}>
        <div ref={host} className="grid size-full place-items-center" />
      </foreignObject>
    </g>
  );
}

function Marker({ p, k, heading, color = "#FFD23F" }: { p: Pt; k: number; heading?: number; color?: string }) {
  return (
    <g data-marker={heading === undefined ? "도착" : "출발"}
      transform={`translate(${p.x} ${p.y}) scale(${k * 2})`}
      strokeLinejoin="round" strokeLinecap="round" pointerEvents="none">
      {heading === undefined ? (
        <g transform={`translate(0 ${-finishCenterY})`}>
          <path d={finishPole} stroke="#202733" strokeWidth={2} />
          <g className="route-finish-cloth">
            <path d={finishFlag} fill="white" stroke="#202733" strokeWidth={1.2} />
            <path d={finishChecks} fill="#202733" />
          </g>
          <circle cy={finishCenterY} r={3.2} fill="#202733" stroke="white" strokeWidth={1.25} />
        </g>
      ) : (
        <path d={startArrow} transform={`rotate(${heading})`} fill={color} stroke="#202733" strokeWidth={1.3} />
      )}
    </g>
  );
}

export default function MapPanel(props: MapViewProps) {
  if (import.meta.env.DEV && props.source?.toUpperCase() === "MOCK")
    return <DesignMap {...props} />;
  return isNativeApp() ? (
    <NativeMap key={props.comparison ? "comparison" : "map"} {...props} />
  ) : import.meta.env.DEV &&
    import.meta.env.VITE_DRIVEUP_API_MODE !== "http" &&
    !import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY ? (
    <DesignMap {...props} />
  ) : (
    <WebKakaoMap {...props} />
  );
}

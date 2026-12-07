import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  parseSavedRouteAnalysis,
  type SavedRouteAnalysis,
} from "../api/http/contract";
import RouteChoices from "../components/RouteChoices";
import GuidancePreview from "./GuidancePreview";
import TripResult, { type TripFinishSnapshot } from "../components/TripResult";
import AvatarDetail from "../components/AvatarDetail";
import { LoadingStatus } from "../components/ui";
import { newTripHistoryId } from "../lib/tripHistory";
import { useTripHistory } from "../hooks/useTripHistory";
import {
  TripNotificationBanner,
  useTripNotifications,
} from "../components/NotificationSettings";
import WebKakaoMap from "../components/WebKakaoMap";
import NativeMap from "../components/NativeMap";
import { isNativeApp, nativeRequest } from "../lib/native";
import { useScreenBack } from "../navigation/useScreenBack";
import { validPoint } from "../map/geometry";
import type { Place, RouteCandidate } from "../types/driveUp";
import "./saved-routes.css";

type SavedInput = {
  data: SavedRouteAnalysis;
  origin: Place;
  destination: Place;
};

function RouteCoordinates({
  routes,
  selected,
  onSelect,
}: {
  routes: RouteCandidate[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const paths = useMemo(() => {
    const projected = routes.map((route) => ({
      id: route.id,
      points: route.geometry!.map((point) => ({
        x: (point.longitude * Math.PI) / 180,
        y: -Math.log(Math.tan(Math.PI / 4 + (point.latitude * Math.PI) / 360)),
      })),
    }));
    const all = projected.flatMap((route) => route.points);
    const minX = Math.min(...all.map((p) => p.x));
    const minY = Math.min(...all.map((p) => p.y));
    const width = Math.max(...all.map((p) => p.x)) - minX;
    const height = Math.max(...all.map((p) => p.y)) - minY;
    const scale = Math.min(
      640 / Math.max(width, 1e-9),
      510 / Math.max(height, 1e-9),
    );
    return projected.map((route) => ({
      id: route.id,
      points: route.points.map((p) => ({
        x: 50 + (640 - width * scale) / 2 + (p.x - minX) * scale,
        y: 50 + (510 - height * scale) / 2 + (p.y - minY) * scale,
      })),
    }));
  }, [routes]);
  const reference = paths[0];
  return (
    <svg
      viewBox="0 0 740 610"
      className="saved-route-coordinates"
      aria-label="저장된 실제 경로 좌표"
    >
      <defs>
        <pattern
          id="coordinate-grid"
          width="40"
          height="40"
          patternUnits="userSpaceOnUse"
        >
          <path d="M40 0H0V40" fill="none" stroke="#e5e8e2" />
        </pattern>
      </defs>
      <rect width="740" height="610" fill="url(#coordinate-grid)" />
      {[...paths]
        .sort((a, b) => Number(a.id === selected) - Number(b.id === selected))
        .map((route) => {
          const points = route.points.map((p) => `${p.x},${p.y}`).join(" ");
          return (
            <g key={route.id}>
              <polyline
                points={points}
                fill="none"
                stroke="white"
                strokeWidth="13"
                strokeLinejoin="round"
              />
              <polyline
                points={points}
                fill="none"
                stroke={route.id === selected ? "#2455af" : "#99a7b6"}
                strokeWidth={route.id === selected ? 8 : 5}
                strokeLinejoin="round"
                strokeLinecap="round"
                data-route-line-id={route.id}
                role="button"
                tabIndex={0}
                aria-label={`경로 ${paths.findIndex((p) => p.id === route.id) + 1} 선택`}
                aria-pressed={route.id === selected}
                onClick={() => onSelect(route.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(route.id);
                  }
                }}
              />
            </g>
          );
        })}
      {reference &&
        [
          reference.points[0],
          reference.points[reference.points.length - 1],
        ].map((point, i) => (
          <g key={i} transform={`translate(${point.x} ${point.y})`}>
            <circle
              r="17"
              fill={i ? "#efad32" : "#2455af"}
              stroke="white"
              strokeWidth="4"
            />
            <text
              y="-29"
              textAnchor="middle"
              fill="#292929"
              fontSize="18"
              fontWeight="600"
            >
              {i ? "도착" : "출발"}
            </text>
          </g>
        ))}
      <text x="704" y="38" textAnchor="end" fill="#70756e" fontSize="16">
        ↑ 북
      </text>
    </svg>
  );
}

export default function SavedRoutesPreview() {
  const [input, setInput] = useState<SavedInput | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [guide, setGuide] = useState(
    () => new URLSearchParams(window.location.search).get("navigation") === "1",
  );
  const [finish, setFinish] = useState<{
    id: string;
    endedAt: number;
    snapshot: TripFinishSnapshot;
    scopeKey: string;
  } | null>(null);
  const history = useTripHistory();
  const run = useRef<{
    id: string;
    scopeKey: string;
    saveTrip: typeof history.saveTrip;
  } | null>(null);
  useEffect(() => {
    if (!guide) run.current = null;
    else if (!history.loading && !run.current)
      run.current = {
        id: newTripHistoryId(),
        scopeKey: history.scopeKey,
        saveTrip: history.saveTrip,
      };
  }, [guide, history.loading, history.scopeKey, history.saveTrip]);
  const [showAvatar, setShowAvatar] = useState(false);
  const notices = useTripNotifications(
    !showAvatar && finish?.scopeKey === history.scopeKey ? finish.id : null,
  );
  const native = isNativeApp();
  const [view, setView] = useState<"coordinates" | "map">(
    native || import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY?.trim()
      ? "map"
      : "coordinates",
  );
  const hasMapKey = Boolean(import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY?.trim());
  useEffect(() => {
    const controller = new AbortController();
    const inputRequest: Promise<unknown> = native
      ? nativeRequest("handoff.routes", {}, controller.signal)
      : fetch("/__handoff__/routes", {
          signal: controller.signal,
          cache: "no-store",
        }).then(async (response) => {
          if (!response.ok) throw Error("전달받은 경로 파일을 연결해 주세요.");
          return response.json();
        });
    inputRequest
      .then((raw) => {
        const body = raw as {
          request: { origin: unknown; destination: unknown };
          response: unknown;
        };
        const data = parseSavedRouteAnalysis(body.response);
        if (
          !validPoint(body.request?.origin) ||
          !validPoint(body.request?.destination)
        )
          throw Error("요청 파일의 출발지·목적지를 확인해 주세요.");
        if (controller.signal.aborted) return;
        setInput({
          data,
          origin: {
            ...body.request.origin,
            id: "origin",
            name: "출발지",
            address: "",
          },
          destination: {
            ...body.request.destination,
            id: "destination",
            name: "목적지",
            address: "",
          },
        });
        setSelected(null);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "경로 파일을 읽지 못했습니다.",
          );
      });
    return () => controller.abort();
  }, [native]);
  const choice = input?.data.routes.find((route) => route.id === selected);
  const hasResult = Boolean(
    finish && finish.scopeKey === history.scopeKey && input && choice,
  );
  function returnFromPreview() {
    if (hasResult && showAvatar) setShowAvatar(false);
    else if (hasResult) setFinish(null);
    else if (guide) setGuide(false);
    window.scrollTo(0, 0);
  }
  useScreenBack(hasResult || (guide && choice) ? returnFromPreview : null);
  if (finish && finish.scopeKey === history.scopeKey && input && choice) {
    if (showAvatar) return <AvatarDetail onBack={returnFromPreview} />;
    return (
      <TripResult
        route={choice}
        originName={input.origin.name}
        destinationName={input.destination.name}
        endedAt={finish.endedAt}
        finish={finish.snapshot}
        historyHref={
          native
            ? "../index.html?native=1&view=history"
            : "../index.html?view=history"
        }
        notice={
          <>
            {history.storageError && (
              <p role="alert" className="trip-result-error">
                {history.storageError}
              </p>
            )}
            <TripNotificationBanner
              notice={notices.notice}
              onDismiss={notices.dismiss}
            />
          </>
        }
        onAvatar={() => setShowAvatar(true)}
        doneLabel="경로 비교로 돌아가기"
        onDone={returnFromPreview}
      />
    );
  }
  if (guide && choice)
    return (
      <GuidancePreview
        key={choice.id}
        route={choice}
        mapSource="REPLAY"
        onBack={returnFromPreview}
        onEnd={(snapshot) => {
          const session = run.current;
          setGuide(false);
          if (!session || session.scopeKey !== history.scopeKey) return;
          const { id, scopeKey, saveTrip } = session;
          const endedAt = Date.now();
          if (
            input &&
            saveTrip({
              id,
              endedAt,
              route: choice,
              finish: snapshot,
              originName: input.origin.name,
              destinationName: input.destination.name,
            })
          )
            notices.tripSaved(id);
          setFinish({ id, endedAt, snapshot, scopeKey });
          window.scrollTo(0, 0);
        }}
      />
    );
  return (
    <main className="saved-routes-preview">
      <header>
        <h1>경로 비교</h1>
        <p>저장된 실제 경로 · 현재 교통정보 아님</p>
      </header>
      {error && <p role="alert">{error}</p>}
      {!input && !error && <LoadingStatus>경로를 불러오는 중…</LoadingStatus>}
      {input && (
        <>
          <section className="saved-routes-map-panel">
            <div className="saved-routes-view" aria-label="표시 방식">
              <button
                data-action="chip"
                aria-pressed={view === "coordinates"}
                onClick={() => setView("coordinates")}
              >
                경로 좌표
              </button>
              <button
                data-action="chip"
                disabled={!native && !hasMapKey}
                aria-pressed={view === "map"}
                onClick={() => setView("map")}
              >
                카카오 지도
              </button>
            </div>
            <div className="saved-routes-map">
              {view === "map" ? (
                <MapSurface
                  native={native}
                  origin={input.origin}
                  destination={input.destination}
                  routes={input.data.routes}
                  selectedRouteId={selected}
                  fastestRouteId={input.data.fastest_route_id}
                  source="REPLAY"
                  onSelectRoute={setSelected}
                />
              ) : (
                <RouteCoordinates
                  routes={input.data.routes}
                  selected={selected}
                  onSelect={setSelected}
                />
              )}
            </div>
            <p className="saved-routes-note">
              {view === "coordinates"
                ? "배경 지도 없이 전달받은 전체 경로 좌표를 표시합니다."
                : "저장 당시 경로를 지도에 표시합니다."}
            </p>
          </section>
          <section className="saved-routes-cards">
            <RouteChoices
              data={input.data}
              selected={selected}
              onSelect={setSelected}
            />
            {input.data.warnings.length > 0 && (
              <p className="saved-routes-note" role="status">
                {input.data.warnings.join(" ")}
              </p>
            )}
            <button
              data-action="primary"
              className="saved-routes-action"
              disabled={!choice}
              onClick={() => {
                setGuide(true);
                window.scrollTo(0, 0);
              }}
            >
              안내 화면 미리보기
            </button>
            <a
              data-action="quiet"
              className="saved-routes-secondary"
              href="./vehicle-heading.html?native=1"
            >
              병아리 방향 보기
            </a>
          </section>
        </>
      )}
    </main>
  );
}

function MapSurface({
  native,
  ...props
}: ComponentProps<typeof WebKakaoMap> & { native: boolean }) {
  return native ? <NativeMap {...props} /> : <WebKakaoMap {...props} />;
}

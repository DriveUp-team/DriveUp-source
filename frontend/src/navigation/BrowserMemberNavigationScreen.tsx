import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import WebKakaoMap from "../components/WebKakaoMap";
import { Button, LoadingStatus } from "../components/ui";
import { useNavigationNight } from "./useNavigationNight";
import { useRouteChangeNotice } from "./useRouteChangeNotice";
import GuidanceFooter from "./GuidanceFooter";
import ManeuverBanner from "./ManeuverBanner";
import { activeDestinationName, rememberDestination } from "./activeDestination";
import { primeSpeedAlert } from "./browserSpeedAlert";
import type { LatLng } from "../types/driveUp";
import MemberNavigationScreen from "./MemberNavigationScreen";
import { MemberTripResult } from "./MemberHistoryScreen";
import {
  BrowserMemberGuidance,
  type BrowserGuidanceSnapshot,
} from "./browserMemberGuidance";
import { memberRouteFromBundle } from "./memberNavigation";
import { useBackLayer } from "./useScreenBack";

type Props = ComponentProps<typeof MemberNavigationScreen> & {
  startRequested?: boolean;
};

export default function BrowserMemberNavigationScreen(props: Props) {
  const { entry } = props;
  const source =
    "selection" in entry ? entry.locationSource : entry.attempt.location_source;
  return source === "REPLAY" ? (
    <MemberNavigationScreen {...props} />
  ) : (
    <BrowserLiveGuidance key={"selection" in entry ? entry.selection.requestId : entry.attempt.id} {...props} />
  );
}

function savedPlace(point: LatLng | undefined, name: string) {
  return point ? { ...point, id: name, name, address: "" } : null;
}

function BrowserLiveGuidance({
  client,
  entry,
  onBack,
  onHistory,
  startRequested = false,
}: Props) {
  const session = useRef<BrowserMemberGuidance | null>(null);
  const [state, setState] = useState<BrowserGuidanceSnapshot | null>(null);

  useEffect(() => {
    const controller = new BrowserMemberGuidance(client, entry, setState);
    session.current = controller;
    if (startRequested || "attempt" in entry) {
      queueMicrotask(() => {
        if (session.current === controller && !document.hidden)
          controller.start();
      });
    }
    const pause = () => controller.pause();
    const visibility = () => {
      if (!document.hidden) controller.tick();
    };
    window.addEventListener("pagehide", pause);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", pause);
      document.removeEventListener("visibilitychange", visibility);
      session.current = null;
      controller.dispose();
    };
  }, [client, entry, startRequested]);
  useBackLayer(state?.phase === "finishing" ? () => {} : null);

  const selection = "selection" in entry ? entry.selection : null;
  const bundle = state?.bundle;
  const attempt = state?.attempt ?? ("attempt" in entry ? entry.attempt : null);
  const destinationName = selection?.destination.name ?? (attempt && activeDestinationName(attempt.id));
  useEffect(() => {
    if (attempt && selection) rememberDestination(attempt.id, selection.destination.name);
  }, [attempt?.id, selection]);
  const map = useMemo(
    () => ({
      origin: bundle
        ? savedPlace(
            bundle.request_snapshot.origin,
            selection?.origin.name ?? "출발",
          )
        : (selection?.origin ?? null),
      destination: bundle
        ? savedPlace(
            bundle.request_snapshot.destination,
            destinationName || `${bundle.request_snapshot.destination.latitude.toFixed(4)}°, ${bundle.request_snapshot.destination.longitude.toFixed(4)}°`,
          )
        : (selection?.destination ?? null),
      routes: bundle
        ? [memberRouteFromBundle(bundle)]
        : selection
          ? [selection.route]
          : [],
      selectedRouteId: bundle?.route_id ?? selection?.route.id ?? null,
    }),
    [bundle, selection, destinationName],
  );

  const night = useNavigationNight();
  const phase = state?.phase ?? "idle";
  const progress = state?.progress;
  const displayed =
    progress ??
    (phase === "locating" || phase === "rerouting"
      ? state?.lastPosition
      : null);
  const changing = phase === "rerouting" || phase === "locating";
  const changeNotice = useRouteChangeNotice(attempt?.id, bundle?.route_version,
    phase === "navigating" && Boolean(progress), progress?.duration ?? null);
  const canStart = phase === "idle" || phase === "error" || phase === "paused";

  useEffect(() => {
    if (phase === "ended" && attempt?.state === "ABORTED") onBack();
  }, [phase, attempt?.state, onBack]);
  if (phase === "ended" && attempt)
    return attempt.state === "ABORTED" ? null :
      <MemberTripResult attempt={attempt} onBack={onHistory} savedNow={state?.arrivalSavedNow} />;

  return (
    <section className="browser-drive-screen flex flex-col gap-4 p-5" data-night={night} aria-label="실시간 길안내">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">실시간 길안내</h1>
        <Button
          variant="ghost"
          onClick={onBack}
          disabled={phase === "finishing"}
        >
          홈으로 돌아가기
        </Button>
      </header>
      <div className="browser-live-map h-[38dvh] min-h-48 overflow-hidden rounded-card">
        <WebKakaoMap
          {...map}
          source="REAL"
          navigation
          night={night}
          livePosition={displayed?.position}
          liveHeading={displayed?.heading}
          livePath={progress?.path}
          liveObservedAt={progress?.path.observedAt ?? state?.lastPosition?.observedAt}
          upcomingTurn={phase === "navigating" ? progress?.upcomingTurn : undefined}
          lastKnownPosition={Boolean(displayed && !progress && (state?.speedValidUntil ?? 0) <= Date.now())}
        />
        {(displayed || (state?.bundle && ["locating", "navigating", "rerouting"].includes(phase))) && (
          <GuidanceFooter routeKey={attempt?.id + "/" + bundle?.route_version} updating={changing && !progress}
            overspeed={state?.overspeed} destination={map.destination?.name} remaining={progress?.remaining ?? null}
            speed={state?.speedKmh} speedValidUntil={state?.speedValidUntil}
            seconds={progress?.duration ?? null} position={progress?.position}
            road={progress?.road} limit={progress?.speedLimit} />
        )}
      </div>
      {progress ? (
        <section aria-label="다음 안내" className="versioned-guidance-state browser-turn-banner">
          <ManeuverBanner guide={{ ...progress.guide, distance_m: progress.distanceToGuide,
            destination_distance_m: progress.destinationDistance }} />
        </section>
      ) : (changing || phase === "finishing") && state?.message ? (
        <LoadingStatus>{state.message}</LoadingStatus>
      ) : (
        <p
          role={phase === "error" ? "alert" : "status"}
          className="rounded-card bg-panel p-4"
        >
          {state?.message ||
            "현재 위치를 허용하면 선택한 경로의 실시간 안내를 시작해요. 다른 탭으로 이동하면 안내를 일시 정지해요."}
        </p>
      )}
      {changeNotice && <p role="status" className="guidance-route-change">{changeNotice}</p>}
      <div className="flex flex-wrap gap-2">
        {canStart && (
          <Button
            onClick={() => {
              primeSpeedAlert();
              session.current?.start();
            }}
          >
            {state?.arrivalPending ? "도착 기록 다시 확인" : attempt ? "위치 확인 후 안내 이어가기" : "실시간 안내 시작"}
          </Button>
        )}
        {attempt && phase !== "finishing" && !state?.arrivalPending && (
          <Button
            variant="light"
            className="guidance-end-button"
            onClick={() => session.current?.end()}
          >
            안내 종료
          </Button>
        )}
      </div>
    </section>
  );
}

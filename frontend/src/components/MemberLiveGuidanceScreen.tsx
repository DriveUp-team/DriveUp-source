import { useNavigationNight } from "../navigation/useNavigationNight";
import { useRouteChangeNotice } from "../navigation/useRouteChangeNotice";
import ManeuverBanner from "../navigation/ManeuverBanner";
import GuidanceFooter, { GuidanceSpeed } from "../navigation/GuidanceFooter";
import {
  isMemberNavigationEnded,
  parseMemberNavigationAttempt,
  type MemberNavigationAttempt,
} from "../navigation/memberNavigation";
import { useBackLayer } from "../navigation/useScreenBack";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Place, RouteCandidate } from "../types/driveUp";
import { nativeRequest } from "../lib/native";
import { openNativeLocationSettings } from "../lib/nativeLocation";
import {
  parseGuidanceState,
  parseReroutedGuidance,
  parseSynchronizedGuidance,
  type NativeGuidanceState,
  type PreparedGuidance,
} from "../navigation/memberNativeGuidance";
import { distanceText, minutesText } from "../lib/format";
import MapPanel from "./DesignMap";
import { Button, LoadingStatus, Notice } from "./ui";
import AppIcon from "./AppIcon";
import AppDialog from "./AppDialog";
import { readGuidanceMuted } from "../lib/guidancePreferences";
import ChickMarker from "./ChickMarker";
import LocationPermissionDialog from "./LocationPermissionDialog";
import TripSaveStatus from "./TripSaveStatus";
import "./versioned-guidance.css";

const cardinalDirections = [
  "북",
  "북동",
  "동",
  "남동",
  "남",
  "남서",
  "서",
  "북서",
];

const bridgeIdentity = (value: PreparedGuidance) => ({
  owner: value.owner,
  search_id: value.search_id,
  route_id: value.route_id,
  route_version: value.route_version,
});

/** Only native-confirmed route/state is rendered. No frontend location simulation or rewards. */
export default function MemberLiveGuidanceScreen({
  prepared: initialPrepared,
  attemptId,
  startRequested,
  route,
  origin,
  destination,
  onBack,
  onEnd,
}: {
  prepared: PreparedGuidance;
  attemptId: string;
  startRequested: boolean;
  route: RouteCandidate;
  origin: Place | null;
  destination: Place | null;
  onBack: () => void;
  onEnd: (attempt: MemberNavigationAttempt) => void;
}) {
  const initialStart = useRef(startRequested);
  const requestedPermission = useRef(false);
  const [dismissedStartMismatch, setDismissedStartMismatch] = useState(false);
  const backgroundSync = useRef(false);
  const rerouteSync = useRef(false);
  const latestState = useRef<NativeGuidanceState | null>(null);
  const finishIntent = useRef(false);
  const arrived = useRef(false);
  const arrivalSaveRetries = useRef(0);
  const [locationPermissionPrompt, setLocationPermissionPrompt] =
    useState(false);
  useBackLayer(() => {
    if (state?.location_issue === "START_MISMATCH" && !dismissedStartMismatch)
      setDismissedStartMismatch(true);
    else if (locationPermissionPrompt) setLocationPermissionPrompt(false);
    else void retireSelection(true);
  });
  const [prepared, setPrepared] = useState(initialPrepared);
  const night = useNavigationNight();
  const trackedTrip = useRef<string | null>(null);
  const [orientation, setOrientation] = useState<{
    heading: number;
    compass: boolean;
  } | null>(null);
  useEffect(() => {
    setOrientation(null);
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.owner !== prepared.owner) return;
      if (detail.heading === null) setOrientation(null);
      else if (
        Number.isInteger(detail.heading) &&
        detail.heading >= 0 &&
        detail.heading < 360
      )
        setOrientation({
          heading: detail.heading,
          compass: detail.compass === true,
        });
    };
    window.addEventListener("driveup-navigation-heading", receive);
    return () =>
      window.removeEventListener("driveup-navigation-heading", receive);
  }, [prepared.owner]);
  const preparedRef = useRef(initialPrepared);
  const rerouteAttempt = useRef(0);
  const resumeSource = useRef<"LIVE" | "REPLAY" | null>(null);
  const transition = useRef(false);
  const transitionEpoch = useRef(0);
  const pendingAction = useRef<AbortController | null>(null);
  const pendingReroute = useRef<AbortController | null>(null);
  const invalidSelection = useRef(false);
  const retirement = useRef<AbortController | null>(null);
  const leaveAfterClose = useRef(false);
  const [exitReason, setExitReason] = useState<"EXIT" | "INTERRUPTED" | null>(
    null,
  );
  const [retiring, setRetiring] = useState(false);
  const [retired, setRetired] = useState(false);
  const [state, setState] = useState<NativeGuidanceState | null>(null);
  const [error, setError] = useState("");
  const [useBackground, setUseBackground] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const revision = useRef(0);
  const alive = useRef(true);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renderedRoute = useMemo(
    () => ({
      ...route,
      id: prepared.route_id,
      geometry: prepared.geometry,
      // Preparation and reroute return spans for this exact version's vertex order.
      traffic_segments:
        state?.source === "REPLAY" ? undefined : prepared.traffic_segments,
      duration_sec: prepared.duration_sec,
      distance_m: prepared.distance_m,
    }),
    [route, prepared, state?.source],
  );
  const routes = useMemo(() => [renderedRoute], [renderedRoute]);
  async function retireSelection(leave = false, record = false) {
    if (!alive.current || retirement.current) return;
    if (record) finishIntent.current = true;
    leaveAfterClose.current = leaveAfterClose.current || leave;
    invalidSelection.current = true;
    pendingAction.current?.abort();
    pendingAction.current = null;
    pendingReroute.current = null;
    transitionEpoch.current++;
    transition.current = false;
    resumeSource.current = null;
    setState(null);
    setExitReason((previous) => previous ?? (leave ? "EXIT" : "INTERRUPTED"));
    setBusy(false);
    setRerouting(false);
    setRetired(false);
    setRetiring(true);
    const controller = new AbortController();
    retirement.current = controller;
    try {
      const value = await nativeRequest(
        finishIntent.current ? "navigation.finish" : "navigation.close",
        bridgeIdentity(preparedRef.current),
        controller.signal,
      );
      if (
        !value ||
        typeof value !== "object" ||
        !("closed" in value) ||
        value.closed !== true ||
        ("cleanup_pending" in value && value.cleanup_pending !== false)
      )
        throw Error("안내 종료를 확인하지 못했어요.");
      if (alive.current && !controller.signal.aborted) {
        if (leaveAfterClose.current) {
          if (finishIntent.current) {
            if (!("attempt" in value))
              throw Error("종료 기록을 확인하지 못했어요.");
            const attempt = parseMemberNavigationAttempt(value.attempt);
            if (attempt.id !== attemptId || !isMemberNavigationEnded(attempt))
              throw Error("종료 기록을 확인하지 못했어요.");
            if (attempt.state === "ABORTED") onBack();
            else onEnd(attempt);
          } else onBack();
        }
        setRetired(true);
      }
    } catch {
      // Only a confirmed close permits leaving this recovery flow as a clean exit.
    } finally {
      if (retirement.current === controller) retirement.current = null;
      if (alive.current && !controller.signal.aborted) setRetiring(false);
    }
  }
  const accept = (value: unknown) => {
    if (invalidSelection.current) return;
    const next = parseGuidanceState(
      value,
      preparedRef.current,
      revision.current,
    );
    if (next && alive.current) {
      if (next.background_active || next.background_rerouting)
        backgroundSync.current = true;
      if (next.source === "LIVE" && next.state === "RUNNING") trackedTrip.current = attemptId;
      const prior = latestState.current;
      if (next.state === "STOPPED" && !next.cleanup_pending && next.precise_permission &&
          next.gps_enabled && prior?.source === "LIVE" &&
          ["RUNNING", "STARTING", "LOCATION_UNCERTAIN"].includes(prior.state))
        resumeSource.current = "LIVE";
      latestState.current = next;

      revision.current = next.revision;
      setError((message) => message === "안내 연결을 다시 확인하고 있어요." ? "" : message);
      setState(next);
    }
  };
  useEffect(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    alive.current = true;
    const controller = new AbortController();
    let pollInFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    const stop = (visibilityOnly = false) => {
      if (pendingReroute.current) return;
      pendingAction.current?.abort();
      pendingAction.current = null;
      if (alive.current) {
        setBusy(false);
        setRerouting(false);
      }
      transitionEpoch.current++;
      transition.current = false;
      const prior = latestState.current;
      if (visibilityOnly && !backgroundSync.current && prior?.source === "LIVE" &&
          ["RUNNING", "STARTING", "LOCATION_UNCERTAIN"].includes(prior.state))
        resumeSource.current = "LIVE";
      else if (!visibilityOnly) resumeSource.current = null;
      void nativeRequest(
        visibilityOnly ? "navigation.visibility" : "navigation.stop",
        { owner: prepared.owner },
      ).catch(() => {});
    };
    const poll = async () => {
      if (
        controller.signal.aborted ||
        document.hidden ||
        pollInFlight ||
        invalidSelection.current
      )
        return;
      pollInFlight = true;
      const base = preparedRef.current;
      const epoch = transitionEpoch.current;
      // Keep reading GPS speed while the HTTP reroute is in flight. Only a confirmed
      // same-version status may update this view until the reroute reply is reconciled.
      const trackingReroute = pendingReroute.current !== null;
      const synchronize = !trackingReroute && (backgroundSync.current || rerouteSync.current);
      try {
        const value = await nativeRequest(
          synchronize ? "navigation.sync" : "navigation.status",
          { owner: prepared.owner },
          controller.signal,
        );
        if (
          !document.hidden &&
          epoch === transitionEpoch.current &&
          base === preparedRef.current &&
          (!transition.current || trackingReroute && pendingReroute.current !== null)
        ) {
          if (trackingReroute) {
            const status = value as NativeGuidanceState | null;
            if (status?.owner === base.owner && status.route_version === base.route_version && status.route_id === base.route_id)
              accept(value);
          } else if (synchronize) {
            const next = parseSynchronizedGuidance(value, base);
            if (next.route_version !== base.route_version) {
              pendingAction.current?.abort();
              pendingAction.current = null;
              transitionEpoch.current++;
              const status = (value as NativeGuidanceState).state;
              resumeSource.current = status === "READY" || status === "STOPPED" ? "LIVE" : null;
              rerouteSync.current = false;
              preparedRef.current = next;
              revision.current = 0;
              latestState.current = null;
              setState(null);
              setPrepared(next);
              setBusy(false);
            } else {
              rerouteSync.current = false;
              if (
                (value as NativeGuidanceState).state !== "STARTING" ||
                (value as NativeGuidanceState).map_ready
              )
                accept(value);
              void nativeRequest(
                "navigation.present",
                bridgeIdentity(base),
              ).catch(() => {});
            }
          } else accept(value);
        }
      } catch {
        if (
          !controller.signal.aborted &&
          !document.hidden &&
          epoch === transitionEpoch.current &&
          base === preparedRef.current &&
          !transition.current
        ) {
          setError("안내 연결을 다시 확인하고 있어요.");
        }
      }
      pollInFlight = false;
      if (!controller.signal.aborted && !document.hidden) {
        clearTimeout(timer);
        timer = setTimeout(poll, 1000);
      }
    };
    const visibility = () => {
      clearTimeout(timer);
      if (document.hidden) {
        stop(true);
        latestState.current = null;
        setState(null);
      } else void poll();
    };
    const resumed = () => {
      clearTimeout(timer);
      void poll();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("driveup-native-resume", resumed);
    void poll();
    return () => {
      alive.current = false;
      resumeSource.current = null;
      controller.abort();
      retirement.current?.abort();
      retirement.current = null;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("driveup-native-resume", resumed);
      stop();
      closeTimer.current = setTimeout(() => {
        void nativeRequest("navigation.close", { owner: prepared.owner }).catch(
          () => {},
        );
      }, 0);
    };
  }, [prepared.owner]);
  useEffect(() => {
    if (backgroundSync.current && !invalidSelection.current)
      void nativeRequest("navigation.present", bridgeIdentity(prepared)).catch(
        () => {
          if (
            alive.current &&
            !document.hidden &&
            preparedRef.current === prepared
          )
            setError("안내 연결을 다시 확인하고 있어요.");
        },
      );
  }, [prepared]);
  async function command(
    action: string,
    payload: Record<string, unknown> = {},
  ) {
    if (
      !alive.current ||
      invalidSelection.current ||
      document.hidden ||
      ((busy || transition.current) && action !== "stop")
    )
      return;
    if (action === "stop" && pendingReroute.current) {
      void retireSelection();
      return;
    }
    if (action === "start" || action === "stop") initialStart.current = false;
    if (action === "start") setDismissedStartMismatch(false);
    const base = preparedRef.current;
    pendingAction.current?.abort();
    const controller = new AbortController();
    pendingAction.current = controller;
    const epoch = ++transitionEpoch.current;
    transition.current = true;
    const current = () =>
      alive.current &&
      !document.hidden &&
      epoch === transitionEpoch.current &&
      base === preparedRef.current &&
      !controller.signal.aborted;
    setBusy(true);
    setError("");
    try {
      if (action === "stop" || action === "cleanup") {
        latestState.current = null;
        setState(null);
        setRerouting(false);
        resumeSource.current = null;
        rerouteAttempt.current = base.route_version;
      }
      const value = await nativeRequest(
        `navigation.${action}`,
        {
          // Explicit stop covers a reroute committed natively before its reply arrives.
          ...(action === "stop" ? { owner: base.owner } : bridgeIdentity(base)),
          ...payload,
          ...(action === "start" && payload.source === "LIVE"
            ? { muted: readGuidanceMuted() }
            : {}),
        },
        controller.signal,
      );
      if (current()) accept(value);
    } catch {
      if (current()) {
        latestState.current = null;
        setState(null);
        resumeSource.current = null;
        rerouteAttempt.current = base.route_version;
        setError("안내 연결을 확인하지 못했어요. 중지 후 다시 시도해 주세요.");
        try {
          const stopped = await nativeRequest(
            "navigation.stop",
            bridgeIdentity(base),
            controller.signal,
          );
          if (current()) accept(stopped);
        } catch {
          /* Keep guidance hidden until a later status reply confirms its state. */
        }
      }
    } finally {
      if (pendingAction.current === controller) pendingAction.current = null;
      if (alive.current && epoch === transitionEpoch.current) {
        transition.current = false;
        setBusy(false);
      }
    }
  }
  const running = state?.state === "RUNNING";
  const starting = state?.state === "STARTING";
  const uncertain = state?.state === "LOCATION_UNCERTAIN";
  const active = running || starting || uncertain;
  const rerouteRequired = state?.state === "REROUTE_REQUIRED";
  const rerouteLocating = state?.state === "REROUTE_LOCATING";
  const reroutePending =
    rerouting || rerouteLocating || state?.background_rerouting;
  const retryAfter = state?.reroute_retry_after_ms ?? null;
  const automaticReroute = rerouteRequired && state?.source === "LIVE" &&
    state.precise_permission && state.gps_enabled !== false && !state.cleanup_pending && retryAfter !== null;
  const showingProgress = running && !reroutePending && !state?.cleanup_pending;
  const updatingTrip = trackedTrip.current === attemptId && !state?.cleanup_pending &&
    (!state ? !error || rerouteSync.current :
      state.location_issue !== "START_MISMATCH" && state.gps_enabled !== false &&
      state.precise_permission && (uncertain || starting || automaticReroute || reroutePending ||
        (["READY", "STOPPED"].includes(state.state) && resumeSource.current === "LIVE")));
  const changeNotice = useRouteChangeNotice(attemptId, prepared.route_version,
    showingProgress && state?.source === "LIVE" && Boolean(state.next), state?.remaining_saved_sec ?? null);
  const showWaitingSpeed = (state?.source === "LIVE" && (active || rerouteRequired || reroutePending)) ||
    ((!state || state.source === "NONE") && resumeSource.current === "LIVE");
  const finished =
    state?.state === "ARRIVAL_ESTIMATED" || state?.state === "REPLAY_FINISHED";
  const nextManeuver = showingProgress ? state?.next : null;
  let statusTitle = "길안내를 준비하고 있어요";
  if (state?.cleanup_pending) statusTitle = "안내를 중지했어요";
  else if (finished)
    statusTitle =
      state.state === "ARRIVAL_ESTIMATED"
        ? "목적지 부근에 도착하여 경로 안내를 종료합니다."
        : "저장 경로 재생이 끝났어요";
  else if (rerouteLocating)
    statusTitle = "재탐색에 사용할 위치를 확인하고 있어요";
  else if (reroutePending) statusTitle = "새 경로를 찾고 있어요";
  else if (automaticReroute) statusTitle = retryAfter > 0
    ? "잠시 후 경로를 다시 찾을게요" : "새 경로를 찾고 있어요";
  else if (rerouteRequired)
    statusTitle = error
      ? "새 경로를 찾지 못했어요"
      : "경로를 다시 확인해 주세요";
  else if (state?.state === "FAILED") statusTitle = "안내를 시작하지 못했어요";
  else if (starting) statusTitle = "현재 위치를 경로에 연결하고 있어요";
  else if (uncertain) statusTitle = "위치를 다시 확인하고 있어요";
  else if (showingProgress)
    statusTitle = state?.next?.text ?? "위치를 확인하고 있어요";

  async function openSettings() {
    const target =
      state?.location_recovery === "APP_SETTINGS"
        ? "app"
        : state?.location_recovery === "DEVICE_SETTINGS"
          ? "device"
          : null;
    if (
      !target ||
      invalidSelection.current ||
      !state?.location_settings_supported ||
      active ||
      finished ||
      state.cleanup_pending ||
      busy ||
      transition.current ||
      document.hidden
    )
      return;
    const base = preparedRef.current;
    const epoch = ++transitionEpoch.current;
    const controller = new AbortController();
    pendingAction.current = controller;
    transition.current = true;
    resumeSource.current = null;
    rerouteAttempt.current = base.route_version;
    setBusy(true);
    setError("");
    const current = () =>
      alive.current &&
      !document.hidden &&
      epoch === transitionEpoch.current &&
      base === preparedRef.current &&
      !controller.signal.aborted;
    try {
      const stopped = await nativeRequest(
        "navigation.stop",
        bridgeIdentity(base),
        controller.signal,
      );
      if (!current()) return;
      const status = parseGuidanceState(stopped, base, revision.current);
      if (!status || status.cleanup_pending || status.match !== "STOPPED")
        throw Error(
          "길안내가 완전히 종료되지 않았어요. 다시 시도해 주세요.",
        );
      accept(stopped);
      await openNativeLocationSettings(target, controller.signal);
    } catch {
      if (current())
        setError(
          "설정 화면을 열지 못했어요. 기기 설정에서 위치 사용·정확한 위치 권한을 확인해 주세요.",
        );
    } finally {
      if (pendingAction.current === controller) pendingAction.current = null;
      if (alive.current && epoch === transitionEpoch.current) {
        transition.current = false;
        setBusy(false);
      }
    }
  }
  function reroute(retry: boolean) {
    if (
      !alive.current ||
      invalidSelection.current ||
      busy ||
      transition.current ||
      document.hidden ||
      state?.cleanup_pending
    )
      return;
    rerouteAttempt.current = prepared.route_version;
    const base = preparedRef.current;
    const source = state?.source;
    const requestId = crypto.randomUUID();
    const epoch = ++transitionEpoch.current;
    const controller = new AbortController();
    pendingAction.current = controller;
    pendingReroute.current = controller;
    rerouteSync.current = source === "LIVE";
    transition.current = true;
    setBusy(true);
    setRerouting(true);
    setError("");
    void nativeRequest(
      "navigation.reroute",
      {
        ...bridgeIdentity(base),
        request_id: requestId,
        retry,
      },
      controller.signal,
    )
      .then((value) => {
        if (
          epoch !== transitionEpoch.current ||
          !alive.current ||
          document.hidden ||
          base !== preparedRef.current
        )
          return;
        let next: PreparedGuidance;
        try {
          next = parseReroutedGuidance(value, base, requestId);
        } catch {
          if (source === "LIVE") setError("안내 연결을 다시 확인하고 있어요.");
          else void retireSelection();
          return;
        }
        rerouteSync.current = false;
        preparedRef.current = next;
        transition.current = false;
        setPrepared(next);
        latestState.current = null;
        setState(null);
        resumeSource.current =
          source === "LIVE" || source === "REPLAY" ? source : null;
      })
      .catch(() => {
        if (alive.current && epoch === transitionEpoch.current) {
          resumeSource.current = null;
          setError("새 경로 요청이 지연됐어요. 현재 위치에서 다시 찾을게요.");
        }
      })
      .finally(() => {
        if (pendingReroute.current === controller)
          pendingReroute.current = null;
        if (pendingAction.current === controller) pendingAction.current = null;
        if (alive.current && epoch === transitionEpoch.current) {
          transition.current = false;
          setBusy(false);
          setRerouting(false);
        }
      });
  }
  useEffect(() => {
    if (
      !rerouteRequired ||
      invalidSelection.current ||
      busy ||
      state?.cleanup_pending ||
      state?.background_rerouting ||
      document.hidden ||
      (state?.source === "LIVE" && (!automaticReroute || retryAfter !== 0)) ||
      (retryAfter !== 0 && rerouteAttempt.current === prepared.route_version)
    )
      return;
    reroute(rerouteAttempt.current === prepared.route_version);
  }, [
    rerouteRequired,
    automaticReroute,
    retryAfter,
    prepared.route_version,
    state?.cleanup_pending,
    state?.background_rerouting,
    busy,
  ]);
  useEffect(() => {
    if (
      initialStart.current &&
      state?.map_ready &&
      !state.precise_permission &&
      !requestedPermission.current &&
      !busy &&
      !document.hidden
    ) {
      requestedPermission.current = true;
      setLocationPermissionPrompt(true);
      return;
    }
    if (
      !state?.map_ready ||
      invalidSelection.current ||
      state.cleanup_pending ||
      busy ||
      (state.state !== "READY" &&
        !(
          (resumeSource.current || (initialStart.current && requestedPermission.current)) &&
          state.state === "STOPPED"
        )) ||
      transition.current ||
      (!resumeSource.current &&
        (!initialStart.current ||
          !state.precise_permission ||
          state.gps_enabled === false)) ||
      document.hidden
    )
      return;
    const source = resumeSource.current ?? "LIVE";
    resumeSource.current = null;
    void command("start", {
      source,
      background: source === "LIVE" && useBackground,
    });
  }, [state, busy]);
  useEffect(() => {
    if (state?.state === "ARRIVAL_ESTIMATED" && !invalidSelection.current &&
        !busy && !document.hidden) {
      arrived.current = true;
      void retireSelection(true, true);
    }
  }, [state?.state, busy]);
  useEffect(() => {
    if (!arrived.current || !exitReason || retiring || retired || arrivalSaveRetries.current >= 3) return;
    const timer = window.setTimeout(() => {
      arrivalSaveRetries.current++;
      void retireSelection(true, true);
    }, [2000, 5000, 10000][arrivalSaveRetries.current]);
    return () => window.clearTimeout(timer);
  }, [exitReason, retiring, retired]);

  if (exitReason && finishIntent.current)
    return (
      <section className="versioned-guidance-exit">
        <h1 className="text-xl font-bold">
          {arrived.current ? "목적지 부근에 도착하여 경로 안내를 종료합니다." : "안내 종료"}
        </h1>
        {retiring || retired ? (
          <TripSaveStatus />
        ) : (
          <Notice
            tone="error"
            title="주행 기록 저장을 확인하지 못했어요"
            action={
              <Button onClick={() => void retireSelection()}>
                안내 종료 다시 시도
              </Button>
            }
          >
            연결 상태를 확인한 뒤 같은 기록의 저장을 다시 시도할 수 있어요.
          </Notice>
        )}
      </section>
    );
  if (exitReason)
    return (
      <section className="versioned-guidance-exit">
        <h1 className="text-xl font-bold">
          {exitReason === "EXIT"
            ? "안내를 종료하고 있어요"
            : "경로를 다시 선택해 주세요"}
        </h1>
        <p role="status">
          {exitReason === "EXIT"
            ? "위치와 음성 안내를 멈춘 뒤 선택 경로로 돌아가요."
            : "경로를 불러오지 못했어요. 선택한 경로에서 다시 시작해 주세요."}
        </p>
        {retiring ? (
          <LoadingStatus>길안내를 종료하는 중…</LoadingStatus>
        ) : retired ? (
          <p role="status">길안내가 종료됐어요.</p>
        ) : (
          <div role="alert">
            <p>안내 종료를 아직 확인하지 못했어요. 다시 시도해 주세요.</p>
            <Button onClick={() => void retireSelection()}>
              안내 종료 다시 시도
            </Button>
          </div>
        )}
        <Button disabled={!retired || retiring} onClick={onBack}>
          선택 경로로 돌아가기
        </Button>
      </section>
    );
  return (
    <section
      className="versioned-guidance"
      data-night={night}
      data-driving={showingProgress}
      data-native-guidance={prepared.owner}
      data-route-version={prepared.route_version}
    >
      <div className="versioned-guidance-top" data-native-map-overlay>
        <header className="versioned-guidance-header">
          <button
            data-action="icon"
            className="versioned-back"
            onClick={() => void retireSelection(true)}
            aria-label="선택 경로로 돌아가기"
          >
            ←
          </button>
          <div>
            <h1>길안내</h1>
            {state?.source === "REPLAY" && <p>저장 경로 재생 · 모의 위치</p>}
          </div>
          <button
            data-action="secondary"
            className="versioned-finish"
            disabled={busy}
            onClick={() => void retireSelection(true, Boolean(onEnd))}
          >
            안내 종료
          </button>
        </header>
        <section
          aria-label="현재 안내 상태"
          className={`versioned-guidance-state ${updatingTrip ? "is-reconnecting" : ""} ${error || state?.cleanup_pending ? "is-error" : !showingProgress ? "is-waiting" : ""}`}
        >
          {nextManeuver ? <ManeuverBanner guide={nextManeuver} /> : updatingTrip ? (
            <div className="guidance-reconnect" role="status"><i aria-hidden="true" />
              {reroutePending || automaticReroute ? "새 경로를 찾고 있어요" : "현재 위치를 확인하고 있어요"}
            </div>
          ) : <>
          <span className="versioned-status-icon" aria-hidden="true"><AppIcon name="locate" size={28} /></span>
          <div className="versioned-next">
            <div role="status">
              <h2>{statusTitle}</h2>
            </div>
            {!showingProgress && !automaticReroute && state?.detail && (
              <p>
                {reroutePending && !state.cleanup_pending
                  ? "기존 회전 안내는 중지 상태예요."
                  : state.detail}
              </p>
            )}
            {automaticReroute && !reroutePending && retryAfter > 0 && (
              <p role="status">약 {Math.ceil(retryAfter / 1000)}초 뒤 현재 위치에서 다시 찾아요.</p>
            )}
            {rerouteRequired && !automaticReroute && !reroutePending && !state?.cleanup_pending && (
              <>
                {error && <p role="alert">{error}</p>}
                {retryAfter !== null && state?.precise_permission && (
                  <p>
                    {retryAfter > 0
                      ? `약 ${Math.ceil(retryAfter / 1000)}초 뒤 재탐색할 수 있어요.`
                      : "현재 위치에서 새 경로를 찾을게요."}
                  </p>
                )}
              </>
            )}
          </div>
          </>}
        </section>
        {changeNotice && <p className="guidance-route-change" role="status">{changeNotice}</p>}
      </div>
      <div
        className="versioned-guidance-map"
        aria-label="안내에 사용하는 선택 경로 지도"
      >
        <MapPanel
          origin={
            prepared.route_version === initialPrepared.route_version
              ? origin
              : null
          }
          destination={destination}
          routes={routes}
          selectedRouteId={prepared.route_id}
          source="REAL"
          nativeOwner={prepared.owner}
          nativeVersion={prepared.route_version}
          night={night}
          navigation
        />
        {running &&
          state?.source === "REPLAY" &&
          state.map_ready &&
          !state.cleanup_pending &&
          !rerouting && (
            <div className="member-live-chick">
              <ChickMarker heading={0} cameraBearing={0} moving size={76} />
            </div>
          )}
      </div>
      {(showingProgress || updatingTrip) && (
        <GuidanceFooter routeKey={attemptId + "/" + prepared.route_version} updating={updatingTrip} overspeed={showingProgress && state?.overspeed} destination={destination?.name} remaining={state?.remaining_geometry_m ?? null}
          speed={state?.current_speed_kmh} speedValidUntil={state?.speed_valid_until_ms}
          showSpeed={state?.source === "LIVE" || updatingTrip}
          seconds={state?.remaining_saved_sec ?? null}
          nativeRoute={showingProgress && state?.source === "LIVE" ? prepared : undefined}
          road={showingProgress ? state?.current_road : null} limit={showingProgress ? state?.speed_limit_kmh : null} />
      )}
      {!showingProgress && !updatingTrip && <div className="versioned-guidance-dock">
        {showWaitingSpeed && <GuidanceSpeed speed={state?.current_speed_kmh}
          limit={null} speedValidUntil={state?.speed_valid_until_ms} />}
        <div
        className="versioned-guidance-controls"
        data-native-map-overlay
        aria-label="안내 조작"
      >
        {!state?.map_ready && (
          <p className="versioned-guidance-notice">
            선택 경로 지도를 연결하고 있어요. 지도가 준비되면 안내를 시작할 수
            있어요.
          </p>
        )}
        {error &&
          (!rerouteRequired || reroutePending || state?.cleanup_pending) && (
            <p role="alert">{error}</p>
          )}
        {state?.location_recovery === "RESTART" &&
          state.location_issue !== "START_MISMATCH" && (
            <p>
              안내와 위치 수신을 중지했어요. 선택 경로의 출발 구간을 확인한 뒤
              ‘안내 다시 시작’을 눌러 주세요. 중간 합류는 아직 지원하지 않아요.
            </p>
          )}
        {(state?.location_recovery === "APP_SETTINGS" ||
          state?.location_recovery === "DEVICE_SETTINGS") && (
          <div role="status">
            <p>
              {state.location_recovery === "DEVICE_SETTINGS"
                ? "기기의 GPS 위치 사용을 켜 주세요."
                : "이 앱에 정확한 위치 권한을 허용해 주세요."}{" "}
              설정에서 돌아와도 안내는 자동으로 시작하지 않아요.
            </p>
            {state.location_settings_supported && (
              <Button
                variant="light"
                disabled={busy || active || finished || state.cleanup_pending}
                onClick={() => void openSettings()}
              >
                {state.location_recovery === "DEVICE_SETTINGS"
                  ? "기기 위치 설정 열기"
                  : "앱 위치 권한 설정 열기"}
              </Button>
            )}
          </div>
        )}
        {state?.cleanup_pending && (
          <div role="alert">
            <p>길안내가 완전히 종료되지 않았어요.</p>
            <Button disabled={busy} onClick={() => void command("cleanup")}>
              안내 종료 다시 시도
            </Button>
          </div>
        )}
        <div className="versioned-guidance-actions">
          {!state?.precise_permission && (
            <Button
              variant="light"
              disabled={busy || active}
              onClick={() => setLocationPermissionPrompt(true)}
            >
              정확한 위치 권한 요청
            </Button>
          )}
          {!initialStart.current && !active && !rerouteRequired && !reroutePending && !finished && state && (
            <Button
              variant="light"
              disabled={
                busy ||
                state?.cleanup_pending ||
                !state?.precise_permission ||
                state?.gps_enabled === false ||
                !state?.map_ready
              }
              onClick={() =>
                void command("start", {
                  source: "LIVE",
                  background: useBackground,
                })
              }
            >
              안내 다시 시작
            </Button>
          )}
          {finished && (
            <Button onClick={() => void retireSelection(true, Boolean(onEnd))}>
              안내 종료 확인
            </Button>
          )}
          {rerouteRequired && !automaticReroute && !reroutePending && (
            <Button onClick={() => void retireSelection(true)}>
              선택 경로 다시 확인
            </Button>
          )}
        </div>
        <details className="versioned-guidance-info">
          <summary data-action="quiet">
            안내 정보
            {orientation && showingProgress && state?.source === "LIVE" && (
              <span className="versioned-navigation-heading">
                {orientation.compass ? "기기 방향" : "이동 방향"}{" "}
                {cardinalDirections[Math.round(orientation.heading / 45) % 8]}{" "}
                {orientation.heading}°
              </span>
            )}
          </summary>
          <p>{state?.voice.status ?? "음성 안내 시작 전"}</p>
          <p>
            전체 경로 {distanceText(prepared.distance_m)} ·{" "}
            {minutesText(prepared.duration_sec)}
          </p>
          {state?.background_supported && (
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={useBackground}
                  disabled={busy || active}
                  onChange={(event) => setUseBackground(event.target.checked)}
                />
                화면 꺼짐 안내 사용
              </label>
              <Button
                variant="light"
                disabled={busy || active}
                onClick={() => void command("notifications")}
              >
                안내 알림 허용
              </Button>
              <p>알림에서 길안내를 중지할 수 있어요.</p>
            </div>
          )}
          <p className="versioned-guidance-boundary">
            {state?.background_active
              ? "화면 꺼짐 안내 실행 중 · 알림에서 중지할 수 있어요."
              : "화면 꺼짐 안내를 사용하지 않으면 앱 전환 시 위치와 음성이 멈춰요."}
          </p>
        </details>
      </div></div>}
      {state?.location_issue === "START_MISMATCH" &&
        !dismissedStartMismatch && (
          <AppDialog
            title="출발지와 현재 위치가 다릅니다"
            compact
            onCancel={() => setDismissedStartMismatch(true)}
          >
            <Button onClick={() => setDismissedStartMismatch(true)}>
              확인
            </Button>
          </AppDialog>
        )}
      {locationPermissionPrompt && (
        <LocationPermissionDialog
          purpose="guidance"
          onCancel={() => setLocationPermissionPrompt(false)}
          onContinue={() => {
            setLocationPermissionPrompt(false);
            if (!state?.precise_permission) void command("permission");
          }}
        />
      )}
    </section>
  );
}

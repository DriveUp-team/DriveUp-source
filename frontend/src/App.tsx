import NativeMemberNavigationScreen from "./navigation/NativeMemberNavigationScreen";
import BrowserMemberNavigationScreen from "./navigation/BrowserMemberNavigationScreen";
import { useCallback, useEffect, useRef, useState } from "react";
import Mascot from "./components/Mascot";
import Home from "./components/Home";
import SavedPlacesScreen from "./components/SavedPlacesScreen";
import LicenseHub from "./components/LicenseHub";
import RouteIncidentDetails from "./components/RouteIncidentDetails";
import HelpScreen from "./components/HelpScreen";
import SourcesScreen from "./components/SourcesScreen";
import AvatarDetail from "./components/AvatarDetail";
import AvatarPicker from "./components/AvatarPicker";
import MemberAvatarProvider, {
  useMemberAvatar,
} from "./components/MemberAvatarProvider";
import TripResult from "./components/TripResult";
import NotificationSettingsScreen from "./components/NotificationSettings";
import { useTripHistory } from "./hooks/useTripHistory";
import { useSavedPlaces, type SavedPlaceSlot } from "./lib/savedPlaces";
import BottomNav, {
  licenseTabHiddenKey,
  licenseHintEnabledKey,
  bottomTabDirection,
  type BottomTab,
} from "./components/BottomNav";
import "./modern-theme.css";
import { AchievementCatalog } from "./components/ConnectedGrowth";
import { useAchievementNotices } from "./hooks/useAchievementNotices";
import {
  MemberActiveNotice,
  type MemberNavigationEntry,
} from "./navigation/MemberNavigationScreen";
import MemberHistoryScreen from "./navigation/MemberHistoryScreen";
import {
  newMemberNavigationRequestId,
  type MemberNavigationAttempt,
} from "./navigation/memberNavigation";
import { isNativeApp, nativeRequest } from "./lib/native";
import { primeSpeedAlert } from "./navigation/browserSpeedAlert";
import { useScreenBack } from "./navigation/useScreenBack";
import { PreferencesConnection } from "./components/NativeConnection";
import JourneyHero from "./components/JourneyHero";
import {
  Welcome,
  Growth,
  Account,
  type GrowthTab,
} from "./components/AppScreens";
import { useDriveUpApi } from "./api/ApiContext";
import { analysisKey, useRouteAnalysis } from "./hooks/useRouteAnalysis";
import { usePreferences } from "./hooks/usePreferences";
import {
  isSamePlace,
  type Place,
  type Preferences,
  type RouteAnalysis,
  type RouteCandidate,
} from "./types/driveUp";
import { countText, distanceText, minutesText, tollText } from "./lib/format";
import { budgetOverageText } from "./lib/routeDifferences";
import { getBrowserOrigin, getHomeBrowserOrigin, watchBrowserOrigin } from "./lib/browserLocation";
import {
  getNativeOrigin,
  NativeLocationError,
  openNativeLocationSettings,
  type NativeLocationSettings,
} from "./lib/nativeLocation";
import LocationPermissionDialog from "./components/LocationPermissionDialog";
import DesignMap from "./components/DesignMap";
import PreferencesEditor from "./components/PreferencesEditor";
import MemberOnboardingGate from "./components/MemberOnboardingGate";
import PlaceSearch from "./components/PlaceSearch";
import RouteComparison, {
  type ComparisonPanelMode,
} from "./components/RouteComparison";
import { errorMessage } from "./components/errorMessage";
import { Button, IconBtn, LoadingStatus, Notice } from "./components/ui";

type Screen =
  | "welcome"
  | "account"
  | "avatar"
  | "avatarChoice"
  | "historyDetail"
  | "notifications"
  | "home"
  | "search"
  | "compare"
  | "confirm"
  | "memberGuide"
  | "profile"
  | "growth"
  | "community"
  | "achievementCatalog"
  | "savedPlaces"
  | "help"
  | "sources";
type OriginLocationState = {
  status: "idle" | "loading" | "success" | "error";
  message: string;
  recovery?: NativeLocationSettings;
};
type AppProps = {
  accountMode?: boolean;
  startAtHome?: boolean;
  onSignOut?: () => void;
  onOpenLogin?: () => void;
};

export default function App(props: AppProps = {}) {
  if (!props.accountMode) return <DriveUpApp {...props} />;
  return (
    <MemberAvatarProvider>
      <MemberOnboardingGate onSignOut={props.onSignOut}>
        {(skipped) => <DriveUpApp {...props} onboardingWasSkipped={skipped} />}
      </MemberOnboardingGate>
    </MemberAvatarProvider>
  );
}

function DriveUpApp({
  accountMode = false,
  startAtHome = false,
  onSignOut,
  onOpenLogin,
  onboardingWasSkipped = false,
}: AppProps & { onboardingWasSkipped?: boolean }) {
  const api = useDriveUpApi();
  const memberAvatar = useMemberAvatar();
  const [activeNoticeOpen, setActiveNoticeOpen] = useState(false);
  const [deferredAttemptId, setDeferredAttemptId] = useState<string | null>(
    null,
  );
  const [catalogReturn, setCatalogReturn] = useState<"account" | "growth">(
    "growth",
  );
  const [fromSavedReplay] = useState(
    () =>
      import.meta.env.DEV &&
      new URLSearchParams(window.location.search).get("view") === "history",
  );
  const [screen, setScreen] = useState<Screen>(
    fromSavedReplay
      ? "growth"
      : accountMode || startAtHome
        ? "home"
        : "welcome",
  );
  const { currentNotice, refresh: refreshAchievements } =
    useAchievementNotices(accountMode, screen === "growth");
  const [tabMotion, setTabMotion] = useState<{
    tab: BottomTab;
    direction: "left" | "right";
  } | null>(null);
  const bottomTab: BottomTab | null =
    screen === "home" || screen === "growth" || screen === "community" || screen === "account"
      ? screen
      : null;
  useEffect(() => {
    if (tabMotion && tabMotion.tab !== bottomTab) setTabMotion(null);
  }, [bottomTab, tabMotion]);
  const tabTrail = useRef<Screen[]>([fromSavedReplay ? "growth" : "home"]);
  const [profileReturn, setProfileReturn] = useState<Screen>("home");
  const [showOnboardingHint, setShowOnboardingHint] =
    useState(onboardingWasSkipped);
  useEffect(() => {
    if (screen !== "home") setShowOnboardingHint(false);
  }, [screen]);
  const [avatarReturn, setAvatarReturn] = useState<"account" | "historyDetail">(
    "account",
  );
  const [avatarChoiceReturn, setAvatarChoiceReturn] = useState<
    "home" | "account"
  >("home");
  const [savedReturn, setSavedReturn] = useState<Screen>("home");
  const [savedSlot, setSavedSlot] = useState<SavedPlaceSlot | undefined>();
  const savedPlaces = useSavedPlaces();
  const [origin, setOrigin] = useState<Place | null>(null);
  const [homePosition, setHomePosition] = useState<Place | null>(null);
  const [hideLicenseTab, setHideLicenseTab] = useState(() => {
    try {
      return localStorage.getItem(licenseTabHiddenKey) === "true";
    } catch {
      return false;
    }
  });
  const [licenseHintEnabled, setLicenseHintEnabled] = useState(() => {
    try {
      return localStorage.getItem(licenseHintEnabledKey) !== "false";
    } catch {
      return true;
    }
  });
  const [licenseHintClosed, setLicenseHintClosed] = useState(false);
  const [dest, setDest] = useState<Place | null>(null);
  const [routeComparison, setRouteComparison] = useState<{
    selection: string | null;
    panel: ComparisonPanelMode;
    showAll: boolean;
  }>({ selection: null, panel: "collapsed", showAll: false });
  const selectRoute = useCallback((id: string) => {
    setRouteComparison((current) =>
      current.selection === id
        ? { selection: null, panel: "collapsed", showAll: false }
        : { ...current, selection: id, showAll: false },
    );
  }, []);
  const [memberEntry, setMemberEntry] = useState<MemberNavigationEntry | null>(
    null,
  );
  const history = useTripHistory();
  const [growthTab, setGrowthTab] = useState<GrowthTab>(
    fromSavedReplay ? "history" : "achievements",
  );
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(
    null,
  );
  const [originLocation, setOriginLocation] = useState<OriginLocationState>({
    status: "idle",
    message: "",
  });
  const [originPermissionPrompt, setOriginPermissionPrompt] = useState<
    (() => void) | null
  >(null);
  const locationRequest = useRef<AbortController | null>(null);
  const homeLocationRequest = useRef<Promise<Place> | null>(null);
  const [stale, setStale] = useState(false);
  const preferences = usePreferences();
  const prefs =
    preferences.state.status === "success" ? preferences.state.data : null;
  // A resume refresh is not a change of route inputs. Keep the last successful
  // preferences for the current API while loading; only a confirmed change
  // invalidates the selected route. The visible form still shows loading/errors.
  const analysisPreferences = useRef<{
    api: typeof api;
    data: Preferences | null;
  }>({ api, data: null });
  if (analysisPreferences.current.api !== api)
    analysisPreferences.current = { api, data: null };
  if (prefs) analysisPreferences.current.data = prefs;
  const analysis = useRouteAnalysis();
  useEffect(
    () => () => {
      locationRequest.current?.abort();
      locationRequest.current = null;
    },
    [],
  );
  useEffect(() => {
    if (screen !== "home" && screen !== "confirm") cancelOriginLocation();
  }, [screen]);

  useEffect(() => {
    if (screen !== "home") return;
    let controller: AbortController | null = null;
    const native = isNativeApp();
    let stopWatch: (() => void) | undefined;
    let permission: PermissionStatus | undefined;
    function stopBrowserWatch() {
      stopWatch?.();
      stopWatch = undefined;
    }
    function permissionChanged() {
      if (permission?.state === "granted") void refresh();
      else {
        controller?.abort();
        stopBrowserWatch();
        setHomePosition(null);
      }
    }
    async function refresh() {
      if (controller || locationRequest.current || document.hidden) return;
      const work = new AbortController();
      controller = work;
      let allowed = false;
      try {
        const status = native
          ? await nativeRequest("location.status", {}, work.signal)
          : await navigator.permissions.query({ name: "geolocation" });
        if (work.signal.aborted || locationRequest.current || !status || typeof status !== "object") return;
        if (!native && "state" in status && permission !== status) {
          permission?.removeEventListener?.("change", permissionChanged);
          permission = status as PermissionStatus;
          permission.addEventListener?.("change", permissionChanged);
        }
        allowed = native
          ? "precise_permission" in status && status.precise_permission === true
          : "state" in status && status.state === "granted";
        if (!allowed) {
          stopBrowserWatch();
          setHomePosition(null);
          return;
        }
        const point = native
          ? getNativeOrigin(work.signal, () => Promise.resolve(false))
          : getHomeBrowserOrigin(work.signal);
        homeLocationRequest.current = point;
        const place = await point;
        if (!work.signal.aborted) setHomePosition(place);
      } catch {
        if (!work.signal.aborted) setHomePosition(null);
      } finally {
        if (allowed && !native && !stopWatch && !work.signal.aborted && !document.hidden) {
          try { stopWatch = watchBrowserOrigin(setHomePosition); }
          catch { /* A browser may only support a single position request. */ }
        }
        if (controller === work) {
          controller = null;
          homeLocationRequest.current = null;
        }
      }
    }
    void refresh();
    const resume = () => {
      if (document.hidden) { controller?.abort(); stopBrowserWatch(); }
      else void refresh();
    };
    window.addEventListener("driveup-native-resume", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      permission?.removeEventListener?.("change", permissionChanged);
      stopBrowserWatch();
      controller?.abort();
      controller = null;
      homeLocationRequest.current = null;
      window.removeEventListener("driveup-native-resume", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [screen]);

  function cancelOriginLocation() {
    if (locationRequest.current) {
      locationRequest.current.abort();
      locationRequest.current = null;
    }
    setOriginLocation({ status: "idle", message: "" });
  }
  function confirmOriginPermission(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || document.hidden) return Promise.resolve(false);
    setOriginLocation({
      status: "loading",
      message: "위치 권한 선택을 기다리고 있어요.",
    });
    return new Promise((resolve) => {
      const cancel = () => finish(false);
      function finish(allowed: boolean) {
        signal.removeEventListener("abort", cancel);
        setOriginPermissionPrompt((current) =>
          current === allow ? null : current,
        );
        resolve(allowed);
      }
      const allow = () => {
        setOriginLocation({
          status: "loading",
          message: "기기에서 위치 권한을 선택해 주세요.",
        });
        finish(true);
      };
      signal.addEventListener("abort", cancel, { once: true });
      setOriginPermissionPrompt(() => allow);
    });
  }
  async function requestOriginLocation() {
    if (!dest || !prefs || locationRequest.current || document.hidden) return;
    const controller = new AbortController();
    const native = isNativeApp();
    locationRequest.current = controller;
    setOriginLocation({
      status: "loading",
      message: native
        ? "기기의 위치 설정을 확인하고 있어요."
        : "현재 기기의 위치를 확인하고 있어요.",
    });
    try {
      const passive = await homeLocationRequest.current?.catch(() => null);
      if (controller.signal.aborted) return;
      const place = passive ?? await (native
        ? getNativeOrigin(
            controller.signal,
            () => confirmOriginPermission(controller.signal),
            () => {
              if (
                locationRequest.current !== controller ||
                controller.signal.aborted
              )
                return;
              setOriginLocation({
                status: "loading",
                message: "현재 기기의 위치를 확인하고 있어요.",
              });
            },
          )
        : getHomeBrowserOrigin(controller.signal));
      if (locationRequest.current !== controller || controller.signal.aborted)
        return;
      locationRequest.current = null;
      setHomePosition(place);
      changePlaces(place, dest);
      runCompare(place, dest);
    } catch (error) {
      if (locationRequest.current !== controller || controller.signal.aborted)
        return;
      setOriginLocation({
        status: "error",
        message:
          error instanceof Error
            ? error.message
            : "현재 위치를 확인하지 못했어요.",
        recovery:
          error instanceof NativeLocationError ? error.recovery : undefined,
      });
    } finally {
      if (locationRequest.current === controller)
        locationRequest.current = null;
    }
  }

  async function openOriginLocationSettings() {
    if (!originLocation.recovery || document.hidden || locationRequest.current)
      return;
    const controller = new AbortController();
    locationRequest.current = controller;
    try {
      await openNativeLocationSettings(
        originLocation.recovery,
        controller.signal,
      );
    } catch {
      if (!controller.signal.aborted)
        setOriginLocation({
          ...originLocation,
          message:
            "설정 화면을 열지 못했어요. 기기 설정에서 직접 확인해 주세요.",
        });
    } finally {
      if (locationRequest.current === controller)
        locationRequest.current = null;
    }
  }

  // 현재 조건(출발지·목적지·성향)의 결과만 사용한다. 조건이 다른 결과는 화면에 쓰지 않는다.
  const key = analysisKey(origin, dest, analysisPreferences.current.data);
  const a = analysis.state;
  const current = a.status !== "idle" && a.key === key ? a : null;
  const data = current?.status === "success" ? current.data : null;
  const selRoute = data?.routes.find((r) => r.id === routeComparison.selection) ?? null;
  useEffect(() => {
    if (data?.mode === "REAL") void refreshAchievements();
  }, [data, refreshAchievements]);

  // 성향 등 조건이 바뀌면 이전 비교 결과와 선택 경로를 초기화한다
  const { reset: resetAnalysis } = analysis;
  useEffect(() => {
    if (a.status !== "idle" && a.key !== key) {
      resetAnalysis();
      setRouteComparison({ selection: null, panel: "collapsed", showAll: false });
    }
  }, [key, a, resetAnalysis]);

  function changePlaces(o: Place | null, d: Place | null) {
    cancelOriginLocation();
    if (a.status !== "idle") setStale(true); // 이전 결과는 확정 결과로 유지하지 않음
    analysis.reset(); // 진행 중 비교도 취소 — 늦게 도착한 응답은 반영되지 않음
    setRouteComparison({ selection: null, panel: "collapsed", showAll: false });
    setOrigin(o);
    setDest(d);
  }
  function runCompare(
    start: Place | null,
    destination: Place | null,
    retry = false,
  ) {
    const preferencesForRoute = analysisPreferences.current.data;
    if (
      !start ||
      !destination ||
      !preferencesForRoute ||
      isSamePlace(start, destination)
    )
      return;
    const requestKey = analysisKey(start, destination, preferencesForRoute);
    if (!requestKey) return;
    setScreen("compare");
    setRouteComparison({ selection: null, panel: "collapsed", showAll: false });
    setStale(false);
    analysis.run(
      requestKey,
      {
        origin: { latitude: start.latitude, longitude: start.longitude },
        destination: {
          latitude: destination.latitude,
          longitude: destination.longitude,
        },
        preferences: preferencesForRoute,
      },
      retry ? destination.name : undefined,
    );
  }
  function leaveCompare() {
    if (a.status === "loading") analysis.reset(); // 화면을 떠나면 진행 중 비교를 취소
    visitTab("home");
  }
  const showMap = screen === "compare" || screen === "confirm";
  function visitTab(tab: BottomTab) {
    const trail = tabTrail.current;
    const index = trail.indexOf(tab);
    if (index < 0) trail.push(tab);
    else trail.splice(index + 1);
    setScreen(tab);
  }
  const openPreferences = () => {
    setProfileReturn(screen);
    setScreen("profile");
  };
  function selectBottomTab(tab: BottomTab) {
    if (!bottomTab || bottomTab === tab) return;
    setTabMotion({ tab, direction: bottomTabDirection(bottomTab, tab) });
    visitTab(tab);
  }
  async function startGuidance() {
    if (!isNativeApp()) primeSpeedAlert();
    if (
      !dest ||
      !selRoute ||
      !data?.search_id ||
      data.mode !== "REAL" ||
      !api.navigation ||
      locationRequest.current ||
      document.hidden
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    locationRequest.current = controller;
    setOriginLocation({ status: "loading", message: "현재 위치를 확인하고 있어요." });
    try {
      const currentOrigin = isNativeApp()
        ? await getNativeOrigin(signal, () => confirmOriginPermission(signal))
        : await getBrowserOrigin(signal);
      if (locationRequest.current !== controller || signal.aborted) return;
      if (document.hidden) throw Error("화면으로 돌아온 뒤 다시 안내를 시작해 주세요.");
      setMemberEntry({
        locationSource: "LIVE",
        selection: {
          origin: currentOrigin,
          searchId: data.search_id,
          route: selRoute,
          requestId: newMemberNavigationRequestId(),
          destination: dest,
        },
      });
      setScreen("memberGuide");
    } catch (error) {
      if (locationRequest.current === controller && !signal.aborted)
        setOriginLocation({
          status: "error",
          message: error instanceof Error ? error.message : "현재 위치에서 안내를 시작하지 못했어요.",
          recovery: error instanceof NativeLocationError ? error.recovery : undefined,
        });
    } finally {
      if (locationRequest.current === controller) locationRequest.current = null;
    }
  }
  function openHistoryList() {
    setGrowthTab("history");
    setSelectedHistoryId(null);
    visitTab("growth");
  }
  function openMemberAttempt(attempt: MemberNavigationAttempt) {
    setMemberEntry({ attempt });
    setScreen("memberGuide");
  }

  const primary = bottomTab !== null;
  const guestHome =
    screen === "home" && !fromSavedReplay && !accountMode && !startAtHome;
  const hasBack =
    screen !== "welcome" &&
    (!primary || tabTrail.current.length > 1 || guestHome);
  function goBack() {
    switch (screen) {
      case "search":
        return setScreen("home");
      case "compare":
        return leaveCompare();
      case "confirm":
        cancelOriginLocation();
        return setScreen(origin && dest ? "compare" : "home");
      case "memberGuide":
        setMemberEntry(null);
        return visitTab("home");
      case "historyDetail":
        return openHistoryList();
      case "avatar":
        return setScreen(avatarReturn);
      case "achievementCatalog":
        return setScreen(catalogReturn);
      case "avatarChoice":
        return setScreen(avatarChoiceReturn);
      case "notifications":
      case "sources":
      case "help":
        return setScreen("account");
      case "profile":
        return setScreen(profileReturn);
      case "savedPlaces":
        return setScreen(savedReturn);
      default:
        if (tabTrail.current.length > 1) {
          tabTrail.current.pop();
          setScreen(tabTrail.current[tabTrail.current.length - 1]);
        } else if (guestHome) setScreen("welcome");
    }
  }
  useScreenBack(
    originPermissionPrompt
      ? cancelOriginLocation
      : hasBack || activeNoticeOpen
        ? goBack
        : null,
  );

  function avatarInvitation(from: "home" | "account") {
    if (memberAvatar.status === "error")
      return (
        <button
          type="button"
          data-action="chip"
          className="avatar-invitation"
          onClick={memberAvatar.reload}
        >
          아바타 선택 상태 다시 확인
        </button>
      );
    if (memberAvatar.status !== "ready" || memberAvatar.kind) return null;
    return (
      <button
        type="button"
        data-action="chip"
        className="avatar-invitation"
        onClick={() => {
          setAvatarChoiceReturn(from);
          setScreen("avatarChoice");
        }}
      >
        함께 달릴 친구 고르기
      </button>
    );
  }

  const panel = (() => {
    switch (screen) {
      case "search":
        return (
          <PlaceSearch
            target="dest"
            otherPlace={null}
            onBack={goBack}
            onPick={(p) => {
              changePlaces(origin, p);
              visitTab("home");
            }}
          />
        );
      case "compare":
        return (
          <RouteComparison
            origin={origin}
            dest={dest}
            state={current}
            selection={routeComparison.selection}
            panel={routeComparison.panel}
            showAll={routeComparison.showAll}
            prefs={prefs}
            onSelect={selectRoute}
            onPanelChange={(panel) => setRouteComparison((current) => ({ ...current, panel }))}
            onShowAllChange={(showAll) => setRouteComparison((current) => ({ ...current, showAll }))}
            onShowAllRoutes={() => setRouteComparison((current) => ({ ...current, selection: null, showAll: true }))}
            onBack={goBack}
            onRetry={() => runCompare(origin, dest, true)}
            onConfirm={() => selRoute && setScreen("confirm")}
          />
        );
      case "confirm":
        return selRoute && origin && dest && data ? (
          <>
            <Confirm
              origin={origin}
              dest={dest}
              route={selRoute}
              analysis={data}
              onBack={goBack}
              onStart={() => void startGuidance()}
              startStatus={originLocation}
              onLocationSettings={() => void openOriginLocationSettings()}
            />
            {originPermissionPrompt && (
              <LocationPermissionDialog
                purpose="guidance"
                onCancel={cancelOriginLocation}
                onContinue={originPermissionPrompt}
              />
            )}
          </>
        ) : (
          <RecoveryScreen
            title="선택한 경로 확인"
            body="확인할 경로가 없어요. 경로 비교에서 후보를 다시 선택해 주세요."
            returnLabel="경로 비교로 돌아가기"
            onBack={goBack}
          />
        );
      case "memberGuide":
        return api.navigation && memberEntry ? (
          <NativeOrBrowserMemberNavigationScreen
            key={
              "selection" in memberEntry
                ? memberEntry.selection.requestId
                : memberEntry.attempt.id
            }
            client={api.navigation}
            entry={memberEntry}
            startRequested={"selection" in memberEntry}
            onBack={goBack}
            onHistory={openHistoryList}
          />
        ) : (
          <RecoveryScreen
            title="안내 정보를 다시 확인해 주세요"
            body="홈에서 진행 중인 안내를 확인할 수 있어요."
            returnLabel="홈으로 돌아가기"
            onBack={() => visitTab("home")}
          />
        );
      case "historyDetail": {
        const entry = history.entries.find(
          (item) => item.id === selectedHistoryId,
        );
        if (!entry)
          return (
            <RecoveryScreen
              title="주행 기록을 찾을 수 없어요"
              body="목록에서 기록을 다시 선택해 주세요."
              returnLabel="주행 기록으로 돌아가기"
              onBack={openHistoryList}
            />
          );
        return (
          <TripResult
            route={entry.route}
            finish={entry.finish}
            originName={entry.originName}
            destinationName={entry.destinationName}
            endedAt={entry.endedAt}
            reward={entry.reward}
            onBack={openHistoryList}
            onAvatar={() => {
              setAvatarReturn("historyDetail");
              setScreen("avatar");
            }}
            doneLabel="주행 기록으로 돌아가기"
            onDone={openHistoryList}
          />
        );
      }
      case "avatar":
        return <AvatarDetail onBack={goBack} />;
      case "avatarChoice":
        return (
          memberAvatar.choose && (
            <AvatarPicker
              onChoose={memberAvatar.choose}
              onBack={goBack}
              onSaved={goBack}
            />
          )
        );
      case "account":
        return (
          <Account
            avatarInvitation={avatarInvitation("account")}
            onAvatar={() => {
              setAvatarReturn("account");
              setScreen("avatar");
            }}
            onProfile={openPreferences}
            onSavedPlaces={() => {
              setSavedSlot(undefined);
              setSavedReturn("account");
              setScreen("savedPlaces");
            }}
            onAchievementCatalog={() => {
              setCatalogReturn("account");
              setScreen("achievementCatalog");
            }}
            onHelp={() => setScreen("help")}
            onSources={() => setScreen("sources")}
            onNotifications={() => setScreen("notifications")}
            authenticated={accountMode}
            onSignOut={onSignOut}
            onOpenLogin={onOpenLogin}
          />
        );
      case "notifications":
        return <NotificationSettingsScreen onBack={goBack} hideLicenseTab={hideLicenseTab}
          licenseHintEnabled={licenseHintEnabled}
          onLicenseHintChange={(enabled) => {
            localStorage.setItem(licenseHintEnabledKey, String(enabled));
            setLicenseHintEnabled(enabled);
            setLicenseHintClosed(false);
          }}
          onHideLicenseTabChange={(hidden) => {
            localStorage.setItem(licenseTabHiddenKey, String(hidden));
            setHideLicenseTab(hidden);
            if (!hidden) setLicenseHintClosed(false);
          }} />;
      case "profile":
        return isNativeApp() &&
          !api.navigation &&
          api.source.kind !== "mock" ? (
          <PreferencesConnection onBack={() => setScreen(profileReturn)} />
        ) : prefs ? (
          <PreferencesEditor
            accountScoped={
              (api.source.kind === "http" || api.source.kind === "native") &&
              !!api.source.accountScoped
            }
            value={prefs}
            onBack={() => setScreen(profileReturn)}
            onSave={async (next) => {
              await preferences.saveLocal(next);
              setStale(a.status !== "idle");
              setScreen(profileReturn);
            }}
          />
        ) : (
          <section className="flex min-h-full flex-col gap-5 px-5 pb-8 pt-5 lg:px-8">
            <TaskHeader
              title="내 운전 성향"
              onBack={() => setScreen(profileReturn)}
            />
            {preferences.state.status === "error" ? (
              <Notice
                tone="error"
                title="운전 성향을 불러오지 못했어요"
                action={
                  <Button
                    type="button"
                    variant="light"
                    onClick={preferences.reload}
                  >
                    다시 시도
                  </Button>
                }
              >
                {errorMessage(preferences.state.error)}
              </Notice>
            ) : (
              <LoadingStatus>운전 성향을 불러오는 중…</LoadingStatus>
            )}
          </section>
        );
      case "community":
        return <LicenseHub />;
      case "growth":
        return (
          <Growth
            onOpenLogin={onOpenLogin}
            onOpenCatalog={() => {
              setCatalogReturn("growth");
              setScreen("achievementCatalog");
            }}
            historyContent={
              api.navigation ? (
                <MemberHistoryScreen
                  client={api.navigation}
                  onResume={openMemberAttempt}
                />
              ) : undefined
            }
            entries={
              import.meta.env.DEV
                ? history.entries
                : history.entries.filter(
                    ({ finish }) =>
                      !finish.usedReplay && finish.locationSource === "LIVE",
                  )
            }
            historyLoading={history.loading}
            historyError={history.storageError}
            sessionOnly={history.sessionOnly}
            onHistoryRetry={history.refresh}
            tab={growthTab}
            onTabChange={setGrowthTab}
            onOpen={(id) => {
              setSelectedHistoryId(id);
              setScreen("historyDetail");
            }}
          />
        );
      case "achievementCatalog":
        return <AchievementCatalog onBack={goBack} />;
      case "savedPlaces":
        return (
          <SavedPlacesScreen
            initialSlot={savedSlot}
            onBack={goBack}
            onChoose={(place) => {
              changePlaces(origin, place);
              visitTab("home");
            }}
          />
        );
      case "sources":
        return <SourcesScreen onBack={goBack} />;
      case "help":
        return <HelpScreen onBack={goBack} onPreferences={openPreferences} />;
      default:
        return (
          <Home
            {...{ origin, dest, stale, originLocation }}
            homePosition={homePosition}
            prefState={preferences.state}
            onDismissOnboardingHint={
              showOnboardingHint
                ? () => setShowOnboardingHint(false)
                : undefined
            }
            onReloadPrefs={preferences.reload}
            onSelectDestination={() => setScreen("search")}
            onCancelLocation={cancelOriginLocation}
            onLocationSettings={openOriginLocationSettings}
            locationPrompt={
              originPermissionPrompt && (
                <LocationPermissionDialog
                  purpose="origin"
                  onCancel={cancelOriginLocation}
                  onContinue={originPermissionPrompt}
                />
              )
            }
            activeNavigationNotice={
              api.navigation && (
                <MemberActiveNotice
                  client={api.navigation}
                  onOpen={openMemberAttempt}
                  onDialogVisibilityChange={setActiveNoticeOpen}
                  deferredAttemptId={deferredAttemptId}
                  onDeferAttempt={setDeferredAttemptId}
                  suspended={Boolean(originPermissionPrompt)}
                />
              )
            }
            avatarInvitation={avatarInvitation("home")}
            onCompare={() => void requestOriginLocation()}
            onPreferences={openPreferences}
            onQuickPlace={(slot) => {
              const existing =
                slot !== "all"
                  ? savedPlaces.places.find((place) => place.slot === slot)
                  : null;
              if (existing) {
                changePlaces(origin, existing.place);
                return;
              }
              setSavedSlot(slot === "all" ? undefined : slot);
              setSavedReturn("home");
              setScreen("savedPlaces");
            }}
            navigation={
              <BottomNav
                current="home"
                hideLicenseTab={hideLicenseTab}
                onDismissLicenseHint={licenseHintEnabled && !licenseHintClosed
                  ? () => setLicenseHintClosed(true)
                  : undefined}
                direction={
                  tabMotion?.tab === "home" ? tabMotion.direction : null
                }
                onNav={selectBottomTab}
              />
            }
          />
        );
    }
  })();

  if (screen === "welcome")
    return (
      <Welcome
        onStart={
          api.source.kind !== "unconfigured"
            ? () => setScreen("home")
            : undefined
        }
        loginNotice={
          api.source.kind === "unconfigured" ? api.source.reason : undefined
        }
      />
    );
  if (screen === "avatarChoice") return panel;

  return (
    <div
      className={`app-shell screen-${screen} flex min-h-dvh flex-col bg-night lg:h-dvh lg:flex-row`}
    >
      <aside
        data-native-map-overlay={
          screen === "compare" || screen === "confirm" ? true : undefined
        }
        className={`relative z-10 flex flex-col bg-night lg:w-[480px] lg:shrink-0 lg:border-r lg:border-line ${showMap ? "order-2 -mt-7 rounded-t-[28px] lg:order-none lg:mt-0 lg:rounded-none" : "min-h-dvh lg:min-h-0"}`}
      >
        <div className="flex-1 lg:overflow-y-auto">
          <div key={screen} className="screen-enter">
            {panel}
          </div>
        </div>
        {bottomTab && bottomTab !== "home" && (
          <BottomNav
            current={bottomTab}
            hideLicenseTab={hideLicenseTab}
            direction={
              tabMotion?.tab === bottomTab ? tabMotion.direction : null
            }
            onNav={selectBottomTab}
          />
        )}
      </aside>
      <main
        className={`relative ${showMap ? "order-1 h-[42dvh] lg:order-none lg:h-auto lg:flex-1" : "hidden lg:block lg:flex-1"}`}
      >
        {screen !== "community" &&
          screen !== "memberGuide" &&
          screen !== "avatar" &&
          screen !== "historyDetail" &&
          screen !== "notifications" && (
            <DesignMap
              origin={origin}
              destination={dest}
              routes={data?.routes ?? []}
              source={
                data?.mode ??
                (import.meta.env.DEV && api.source.kind === "mock" && showMap
                  ? "MOCK"
                  : undefined)
              }
              fastestRouteId={data?.score_version === "driveup-preference-v1" ? undefined : data?.fastest_route_id}
              selectedRouteId={selRoute?.id ?? null}
              comparison={showMap}
              onlySelectedRoute={screen === "confirm" || (screen === "compare" && routeComparison.panel === "compact")}
              showAllRoutes={screen === "compare" && routeComparison.showAll}
              showAccidentHotspots={screen === "compare"}
              onSelectRoute={
                screen === "compare" && data ? selectRoute : undefined
              }
            />
          )}
        {!showMap && (
          <JourneyHero
            pose={
              screen === "growth" || screen === "avatar"
                ? "growth"
                : screen === "account"
                  ? "profile"
                  : screen === "historyDetail"
                    ? "celebrate"
                    : screen === "profile"
                      ? "prepare"
                      : "search"
            }
          />
        )}
        {screen === "confirm" && selRoute && <MapLegend route={selRoute} />}
      </main>
      {screen === "growth" && (
        <div className="achievement-notice-region" role="status">
          {currentNotice && (
            <span key={currentNotice} className="achievement-notice">
              {currentNotice} 업적 완료!
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function TaskHeader({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="task-header flex items-center gap-2">
      <IconBtn
        label="이전 화면으로"
        onClick={onBack}
        className="-ml-2 hover:bg-panel"
      >
        <span className="text-[22px]">←</span>
      </IconBtn>
      <h1 className="text-[22px] font-bold">{title}</h1>
      {children && <span className="ml-auto">{children}</span>}
    </header>
  );
}

function Confirm({
  origin,
  dest,
  route,
  analysis,
  onBack,
  onStart,
  startStatus,
  onLocationSettings,
}: {
  origin: Place;
  dest: Place;
  route: RouteCandidate;
  analysis: RouteAnalysis;
  onBack: () => void;
  onStart: () => void;
  startStatus: OriginLocationState;
  onLocationSettings: () => void;
}) {
  const { navigation } = useDriveUpApi();
  const canStart = Boolean(
    navigation && analysis.mode === "REAL" && analysis.search_id,
  );
  return (
    <div className="flex min-w-0 flex-col gap-3 px-5 pb-4 pt-3 lg:px-8 lg:pt-4">
      <TaskHeader title="선택 경로 상세" onBack={onBack} />
      <section
        aria-label="선택 경로 요약"
        className="flex min-w-0 flex-col gap-3.5 text-ink"
      >
        <RouteDetailMetrics
          durationSec={route.duration_sec}
          distanceM={route.distance_m}
          tollKrw={route.toll_krw}
          overageText={budgetOverageText(
            analysis.routes.find((item) => item.id === analysis.fastest_route_id),
            route,
            analysis.allowed_extra_sec,
          )}
        />
        <dl className="grid gap-2 px-3.5 text-sm">
          <div className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2">
            <dt className="text-muted">출발</dt>
            <dd className="font-semibold [overflow-wrap:anywhere]">
              {origin.name}
            </dd>
          </div>
          <div className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2">
            <dt className="text-muted">도착</dt>
            <dd className="font-semibold [overflow-wrap:anywhere]">
              {dest.name}
            </dd>
          </div>
        </dl>
        <dl className="grid grid-cols-3 divide-x divide-line border-t border-line pt-3 text-xs">
          {(
            [
              ["좌회전", route.left_turn_count],
              ["우회전", route.right_turn_count ?? null],
              ["유턴", route.uturn_count],
            ] as const
          ).map(([label, count]) => (
            <div key={label} className="min-w-0 space-y-1 px-3.5">
              <dt className="text-muted">{label}</dt>
              <dd className="break-words text-sm font-semibold tabular-nums">{countText(count)}</dd>
            </div>
          ))}
        </dl>
        {analysis.mode === "REAL" && <RouteIncidentDetails report={route.incidents} history={route.incident_history} />}
      </section>
      <Button className="w-full" disabled={!canStart || startStatus.status === "loading"} onClick={onStart}>
        {startStatus.status === "loading" ? "안내를 연결하고 있어요" : "안내 시작"}
      </Button>
      {startStatus.status === "loading" && (
        <LoadingStatus>{startStatus.message}</LoadingStatus>
      )}
      {startStatus.status === "error" && (
        <Notice tone="error" title="길안내 연결 확인"
          action={startStatus.recovery && (
            <Button variant="light" onClick={onLocationSettings}>위치 설정 열기</Button>
          )}>
          {startStatus.message}
        </Notice>
      )}
      {!canStart && (
        <p role="status" className="text-sm text-muted">
          {navigation
            ? "이 경로의 길안내 정보를 불러올 수 없어요."
            : "실시간 길안내를 이용하려면 로그인해 주세요."}
        </p>
      )}
    </div>
  );
}

const metricRevealSteps = 7;

function RouteDetailMetrics({
  durationSec,
  distanceM,
  tollKrw,
  overageText,
}: {
  durationSec: number | null;
  distanceM: number | null;
  tollKrw: RouteCandidate["toll_krw"];
  overageText: string | null;
}) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let tick = 0;
    const timer = window.setInterval(() => {
      tick += 1;
      setStep(tick);
      if (tick === metricRevealSteps) window.clearInterval(timer);
    }, 60);
    return () => window.clearInterval(timer);
  }, []);

  function scramble(value: string) {
    const digitCount = value.match(/\d/g)?.length ?? 0;
    let digitIndex = 0;
    return value.replace(/\d/g, (digit) => {
      const index = digitIndex++;
      const revealAt = metricRevealSteps - digitCount + index + 1;
      if (step >= revealAt) return digit;
      // Reveal only the selected route's digits; intermediate estimates can be mistaken for real ones.
      return "·";
    });
  }

  return (
    <dl className="grid grid-cols-2 rounded-[14px] bg-white py-3">
      {[
        ["예상 시간", minutesText(durationSec)],
        ["거리", distanceText(distanceM)],
      ].map(([label, value]) => (
        <div className="min-w-0 px-3.5 first:border-r first:border-line" key={label}>
          <dt className="text-xs font-medium text-muted">{label}</dt>
          <dd className="text-xl font-bold tabular-nums">
            <span aria-hidden="true" className="motion-reduce:hidden">
              {scramble(value)}
            </span>
            <span className="motion-safe:sr-only">{value}</span>
          </dd>
          {label === "예상 시간" && overageText && (
            <dd className="mt-1 text-xs font-medium text-muted">{overageText}</dd>
          )}
        </div>
      ))}
      <div className="col-span-2 mx-3.5 mt-2 flex items-baseline justify-between gap-2 border-t border-line pt-2 text-sm">
        <dt className="text-muted">통행료</dt>
        <dd className="font-semibold tabular-nums">{tollText(tollKrw)}</dd>
      </div>
    </dl>
  );
}

function NativeOrBrowserMemberNavigationScreen(
  props: Parameters<typeof BrowserMemberNavigationScreen>[0] & {
  },
) {
  const source = "selection" in props.entry ? props.entry.locationSource : props.entry.attempt.location_source;
  return isNativeApp() && source === "LIVE"
    ? <NativeMemberNavigationScreen {...props} />
    : <BrowserMemberNavigationScreen {...props} />;
}

function MapLegend({ route }: { route: RouteCandidate }) {
  return (
    <div className="absolute bottom-10 left-3 hidden rounded-[20px] bg-ink/90 px-4 py-3 text-[15px] text-mist lg:block">
      <span className="mr-2 inline-block h-1.5 w-6 rounded-full bg-route align-middle" />
      선택한 경로 · {minutesText(route.duration_sec)}
    </div>
  );
}

function RecoveryScreen({
  title,
  body,
  onBack,
  returnLabel,
}: {
  title: string;
  body: string;
  onBack: () => void;
  returnLabel: string;
}) {
  return (
    <div className="flex min-h-dvh flex-col gap-5 px-5 pt-4 lg:min-h-full lg:px-8 lg:pt-8">
      <TaskHeader title={title} onBack={onBack} />
      <div className="flex flex-col items-center gap-4 rounded-card bg-panel p-8 text-center">
        <Mascot pose="empty" className="h-32 w-32" />
        <p className="text-[16px] leading-7 text-muted">{body}</p>
        <Button variant="light" onClick={onBack}>
          {returnLabel}
        </Button>
      </div>
    </div>
  );
}

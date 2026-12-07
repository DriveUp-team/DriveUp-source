import type { ReactNode } from "react";
import type { SavedPlaceSlot } from "../lib/savedPlaces";
import type { Place, RouteCandidate } from "../types/driveUp";
import type { NativeLocationSettings } from "../lib/nativeLocation";
import { isSamePlace } from "../types/driveUp";
import type { PreferencesState } from "../hooks/usePreferences";
import { isNativeApp } from "../lib/native";
import DesignMap from "./DesignMap";
import Mascot from "./Mascot";
import AppIcon from "./AppIcon";
import { Button, LoadingStatus, Notice } from "./ui";
import { errorMessage } from "./errorMessage";

const homeRoutes: RouteCandidate[] = [];

type HomeProps = {
  origin: Place | null;
  homePosition: Place | null;
  dest: Place | null;
  stale: boolean;
  originLocation: {
    status: "idle" | "loading" | "success" | "error";
    message: string;
    recovery?: NativeLocationSettings;
  };
  prefState: PreferencesState;
  onDismissOnboardingHint?: () => void;
  onReloadPrefs: () => void;
  onSelectDestination: () => void;
  onCancelLocation: () => void;
  onLocationSettings: () => void;
  locationPrompt?: ReactNode;
  activeNavigationNotice?: ReactNode;
  avatarInvitation?: ReactNode;
  onCompare: () => void;
  onPreferences: () => void;
  onQuickPlace: (slot: SavedPlaceSlot | "all") => void;
  navigation: ReactNode;
};

/** Presentation only: existing place selection, location and route requests own the data. */
export default function Home({
  origin,
  homePosition,
  dest,
  stale,
  originLocation,
  prefState,
  onDismissOnboardingHint,
  onReloadPrefs,
  onSelectDestination,
  onCancelLocation,
  onLocationSettings,
  locationPrompt,
  activeNavigationNotice,
  avatarInvitation,
  onCompare,
  onPreferences,
  onQuickPlace,
  navigation,
}: HomeProps) {
  const same = isSamePlace(origin, dest);
  const locating = originLocation.status === "loading";
  const ready = !!dest && !locating && prefState.status === "success";
  const hint = !dest
    ? "목적지를 선택하면 현재 위치에서 출발해요."
    : prefState.status !== "success"
      ? "운전 성향을 불러온 뒤 길을 찾을 수 있어요."
      : "현재 위치에서 출발하는 경로를 찾아요.";
  return (
    <div
      className={`map-home modern-home ${isNativeApp() ? "native-home" : ""}`}
    >
      <div className="home-map">
        <DesignMap
          homeLocation={Boolean(homePosition)}
          focusDestination={Boolean(dest)}
          origin={homePosition}
          destination={dest}
          routes={homeRoutes}
          selectedRouteId={null}
        />
      </div>
      <div className="home-top" data-native-map-overlay>
        <section aria-label="경로 찾기" className="home-search-card">
          <div className="home-field-list">
            <div className="home-field home-origin">
              <span
                aria-hidden="true"
                className="home-field-dot home-field-dot--origin"
              />
              <span>출발 · 현재 위치</span>
            </div>
            <button
              data-action="quiet"
              type="button"
              aria-label="목적지"
              className="home-field"
              onClick={onSelectDestination}
            >
              <span
                aria-hidden="true"
                className="home-field-dot home-field-dot--dest"
              />
              <span className="home-field-copy">
                <span title={dest?.address}>
                  목적지{dest?.address && " · " + dest.address}
                </span>
                <strong className={!dest ? "is-placeholder" : ""}>
                  {dest?.name ?? "어디로 갈까요?"}
                </strong>
              </span>
            </button>
          </div>
        </section>
        <div className="quick-places" aria-label="빠른 목적지 검색">
          {(
            [
              ["집", "home", "home"],
              ["학교", "school", "school"],
              ["회사", "work", "work"],
              ["즐겨찾기", "star", "all"],
            ] as const
          ).map(([label, icon, slot]) => (
            <button
              data-action="chip"
              key={label}
              type="button"
              onClick={() => onQuickPlace(slot)}
            >
              <AppIcon name={icon} size={16} />
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="home-notices" data-native-map-overlay>
        {activeNavigationNotice}
        {avatarInvitation}
        {stale && (
          <Notice tone="warn" title="장소가 바뀌었어요">
            이전 비교 결과와 선택한 경로는 사용하지 않아요. 경로를 다시 비교해
            주세요.
          </Notice>
        )}
        {same && (
          <Notice tone="warn" title="현재 위치가 목적지와 같아요">
            다른 목적지를 선택해 주세요.
          </Notice>
        )}
      </div>
      <div className="home-bottom" data-native-map-overlay>
        <section className="home-start-card" aria-label="길 찾기 시작">
          <div className="home-greeting">
            <Mascot pose="search" alt="지도를 펼쳐 든 병아리" />
            <div className="home-greeting-copy">
              <h1>
                {dest ? `${dest.name}까지 편한 길을 찾아요` : "어디로 갈까요?"}
              </h1>
              <p>{hint}</p>
            </div>
            <button
              type="button"
              data-action="icon"
              className="home-preferences"
              title="내 운전 성향 설정"
              onClick={onPreferences}
            >
              <AppIcon name="settings" size={18} />
              <span>성향 설정</span>
            </button>
          </div>
          {onDismissOnboardingHint && (
            <div className="home-preferences-message justify-between rounded-lg bg-mist px-3">
              <p role="status">
                나중에 내 정보 → 내 운전 성향에서 설정할 수 있어요.
              </p>
              <button
                type="button"
                className="min-h-11 shrink-0 px-2 font-medium"
                aria-label="성향 설정 안내 닫기"
                onClick={onDismissOnboardingHint}
              >
                닫기
              </button>
            </div>
          )}
          {locating && originLocation.message ? (
            <LoadingStatus>{originLocation.message}</LoadingStatus>
          ) : originLocation.message && (
            <p
              className={`home-location-message ${originLocation.status === "error" ? "is-error" : ""}`}
              role="status"
            >
              {originLocation.message}
            </p>
          )}
          {locating && (
            <Button variant="ghost" onClick={onCancelLocation}>
              위치 요청 취소
            </Button>
          )}
          {originLocation.recovery && (
            <Button variant="light" onClick={onLocationSettings}>
              {originLocation.recovery === "app"
                ? "앱 위치 권한 설정 열기"
                : "기기 위치 설정 열기"}
            </Button>
          )}
          {prefState.status === "loading" && (
            <LoadingStatus className="home-preferences-message">
              운전 성향을 불러오는 중…
            </LoadingStatus>
          )}
          {prefState.status === "error" && (
            <div role="alert" className="home-preferences-error">
              <strong>운전 성향을 불러오지 못했어요</strong>
              <p>{errorMessage(prefState.error)}</p>
              <button
                type="button"
                data-action="secondary"
                onClick={onReloadPrefs}
              >
                다시 시도
              </button>
            </div>
          )}
          <Button className="w-full" disabled={!ready} onClick={onCompare}>
            {locating ? "현재 위치 확인 중…" : "나에게 맞는 길 찾기"}
          </Button>
        </section>
      </div>
      {navigation}
      {locationPrompt}
    </div>
  );
}

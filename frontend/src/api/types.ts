import type {
  LatLng,
  Place,
  Preferences,
  RouteAnalysis,
  RouteAnalyzeRequest,
} from "../types/driveUp";
import type { AvatarChoice, AvatarKind } from "./avatar";

export type RequestOptions = { signal?: AbortSignal };
export type AddressInput = LatLng | { owner: string; route_version: number };
export type RoadAddress = { road_address: string; road_name: string; locality: string };

export type OnboardingState = {
  status: "required" | "finished";
  preferences: Preferences;
};

export type OnboardingAction =
  { action: "complete"; preferences: Preferences } | { action: "skip" };

/** 예시 모드에서만 보여주는 시연 안내 (검색어 예시와 상태 재현용 검색어) */
export type MockDemoHints = {
  suggestions: string[];
  noResultQuery: string;
  failureQuery: string;
};

/** 현재 화면이 어떤 데이터 출처를 쓰는지. 'http' 도 '연동 검증 완료'를 뜻하지 않는다. */
export type ApiSource =
  | { kind: "mock"; demo: MockDemoHints }
  | { kind: "http"; baseUrl: string; accountScoped?: boolean }
  | { kind: "native"; accountScoped?: boolean }
  | { kind: "unconfigured"; reason: string };

/**
 * 화면이 사용하는 유일한 데이터 인터페이스.
 * 예시 구현(mock)과 서버 구현(http)이 같은 모양을 갖기 때문에 src/api/index.ts 에서 교체할 수 있다.
 * 모든 함수는 signal 로 취소할 수 있어야 하며, 취소 시 AbortError 를 던진다.
 */
export interface DriveUpApi {
  readonly source: ApiSource;
  /** Only offered after the member server advertises authenticated guidance. */
  readonly navigation?: import("../navigation/memberNavigation").MemberNavigationClient;
  /** Opaque device-local namespace after login verification; never a bearer credential. */
  getLocalHistoryScope?(): string | null;
  /** Read only. Never creates sessions or awards XP. */
  getGrowth?(
    options?: RequestOptions,
  ): Promise<import("./growth").GrowthSnapshot>;
  reportCompletedUse?(
    input: { token: string; search_id: string; route_id: string },
    options?: RequestOptions,
  ): Promise<import("./growth").CompletedUseReceipt>;
  /** GET /api/v1/places?q= — 일치하는 장소가 없으면 빈 배열 */
  searchPlaces(query: string, options?: RequestOptions): Promise<Place[]>;
  getCurrentAddress?(input: AddressInput, options?: RequestOptions): Promise<RoadAddress>;
  /** GET /api/v1/preferences */
  getPreferences(options?: RequestOptions): Promise<Preferences>;
  /** Authenticated browser adapter only; existing preview adapters stay local. */
  savePreferences?(
    value: Preferences,
    options?: RequestOptions,
  ): Promise<Preferences>;
  /** Verified member session only. Legacy servers may return 404. */
  getOnboarding?(options?: RequestOptions): Promise<OnboardingState>;
  finishOnboarding?(
    value: OnboardingAction,
    options?: RequestOptions,
  ): Promise<OnboardingState>;
  /** First avatar choice is stored by the verified member account. */
  getAvatar?(options?: RequestOptions): Promise<AvatarChoice>;
  chooseAvatar?(
    kind: AvatarKind,
    options?: RequestOptions,
  ): Promise<AvatarChoice>;
  /** POST /api/v1/routes/analyze */
  analyzeRoutes(
    request: RouteAnalyzeRequest,
    options?: RequestOptions,
  ): Promise<RouteAnalysis>;
}

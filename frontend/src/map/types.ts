import type { Place, RouteCandidate } from "../types/driveUp";

/**
 * 지도 컴포넌트 교체 경계.
 * HTTP 브라우저는 WebKakaoMap, 예시 모드는 DesignMap, Android는 NativeMap을 사용한다.
 *   - 입력: 출발지·목적지(latitude/longitude), 경로 후보(geometry), 선택된 경로 ID
 *   - 이벤트: onSelectRoute — 지도에서 경로를 눌렀을 때 (선택 가능한 화면에서만 전달)
 * 확대·축소·전체 보기는 지도 구현 내부 책임이다.
 */
export type MapViewProps = {
  origin: Place | null;
  /** Home uses a device position marker, separate from route endpoints. */
  homeLocation?: boolean;
  /** Center the home map on a newly selected destination. */
  focusDestination?: boolean;
  destination: Place | null;
  routes: RouteCandidate[];
  selectedRouteId: string | null;
  recommendedRouteId?: string | null;
  fastestRouteId?: string | null;
  source?: string;
  /** App-local guidance owner; binds the rendered map to its native session. */
  nativeOwner?: string;
  /** Forces a fresh native map acknowledgement when a guidance bundle changes. */
  nativeVersion?: number;
  /** Show guidance without a static departure marker. On Android, place the map under the cards. */
  navigation?: boolean;
  night?: boolean;
  /** Use stable candidate colors on comparison and confirmation maps. */
  comparison?: boolean;
  onlySelectedRoute?: boolean;
  showAllRoutes?: boolean;
  showAccidentHotspots?: boolean;
  onSelectRoute?: (routeId: string) => void;
};

/** Camera presentation input. The owning screen keeps REPLAY and verified LIVE fixes separate. */
export type ReplayMapFollow = {
  latitude: number;
  longitude: number;
  heading: number;
  zoom: number;
  headingUp: boolean;
  progress: number;
};

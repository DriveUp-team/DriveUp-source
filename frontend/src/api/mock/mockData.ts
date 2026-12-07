// 예시 데이터 — 예시 API(mockDriveUpApi.ts)만 사용한다. 화면 컴포넌트에서 직접 가져오지 않는다.
// 좌표는 시연용 예시 값이며 실제 장소 정보와 다를 수 있다. p6~p9 는 가상의 장소다.
import type { Place, Preferences } from "../../types/driveUp";

export const mockPreferences: Preferences = {
  left_turn: 3,
  uturn: 4,
  congestion: 2,
  max_extra_minutes: 10,
};

export const mockPlaces: Place[] = [
  {
    id: "p1",
    name: "서울시청",
    address: "서울 중구 세종대로 110",
    latitude: 37.5663,
    longitude: 126.9779,
  },
  {
    id: "p2",
    name: "여의도 한강공원",
    address: "서울 영등포구 여의동로 330",
    latitude: 37.5284,
    longitude: 126.9336,
  },
  {
    id: "p3",
    name: "서울역",
    address: "서울 용산구 한강대로 405",
    latitude: 37.5547,
    longitude: 126.9707,
  },
  {
    id: "p4",
    name: "강남역",
    address: "서울 강남구 강남대로 396",
    latitude: 37.4979,
    longitude: 127.0276,
  },
  {
    id: "p5",
    name: "잠실 종합운동장",
    address: "서울 송파구 올림픽로 25",
    latitude: 37.515,
    longitude: 127.073,
  },
  {
    id: "p6",
    name: "외딴 산장 주차장",
    address: "강원 예시군 예시면 산길 1",
    latitude: 37.8,
    longitude: 128.4,
  },
  {
    id: "p7",
    name: "섬마을 선착장",
    address: "전남 예시군 예시도 선착장길 7",
    latitude: 34.6,
    longitude: 126.2,
  },
  {
    id: "p8",
    name: "비교 실패 예시 지점",
    address: "시연용 · 첫 경로 비교 요청이 실패해요",
    latitude: 37.54,
    longitude: 127.0,
  },
  {
    id: "p9",
    name: "추천 없음 예시 지점",
    address: "시연용 · 후보는 있지만 추천이 없어요",
    latitude: 37.53,
    longitude: 126.99,
  },
];

/** 장소 ID별 경로 비교 시나리오 (출발지·목적지 중 하나라도 해당하면 적용) */
export const mockScenarioByPlace: Record<
  string,
  "no_route" | "fail_once" | "single_no_info" | "single" | "no_recommendation"
> = {
  p7: "no_route",
  p8: "fail_once",
  p6: "single_no_info",
  p5: "single",
  p9: "no_recommendation",
};

/** 시연용 검색어 */
export const demoQueries = { noResult: "없는장소", failure: "연결오류" };

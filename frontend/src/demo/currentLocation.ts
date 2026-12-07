// 위치 권한 시연용 고정 위치. 실제 GPS·기기 위치 기능은 구현하지 않았다.
// 좌표는 예시 값이며, 서버 모드에서도 이 값이 그대로 요청에 들어가므로 실제 연동 시 기기 위치로 교체해야 한다.
import type { Place } from "../types/driveUp";

export const demoCurrentLocation: Place = {
  id: "here",
  name: "현재 위치",
  address: "시연용 예시 위치 (GPS 미연결)",
  latitude: 37.5651,
  longitude: 126.9895,
};

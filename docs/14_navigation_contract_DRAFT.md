# 내비게이션 공통 데이터 계약 초안
계획 버전: 2026-10-06-nav-1. **미구현 설계**이며 현재 서버에서 호출할 수 있는 API가 아니다. 별도 팀 ZIP의 기존 `/api/v1/...` API와 `docs/openapi.json`은 그대로 보존했다.

## 경로 한 묶음
`search_id`, `route_id`, `route_version`, `provider`, `geometry_hash`, `created_at`, `expires_at`, `origin`, `destination`, `preferences_snapshot`, `duration_sec`, `distance_m`, `geometry`, `guides`, `data_quality`를 함께 다룬다. 경로의 버전은 좌표선 또는 안내 목록이 바뀔 때 증가한다.
좌표는 내부 표기 `latitude`, `longitude`와 WGS84를 사용한다. 공급자 좌표계(KATEC 등) 변환은 어댑터 한 곳에서 처리하고 값 범위를 시험한다. 거리 m, 시간 sec, 시간값 UTC ISO8601. hash는 SHA-256 등 내용 일치 확인용으로 쓰며 좌표계·정밀도·정규화 규칙이 같아야 한다. 다른 공급자의 경로가 같은 길인지 단순 hash만으로 판정하지 않는다.

`guides[]`: `guide_id`, `route_version`, `type`, `text`, `location`, `route_distance_m`(출발점부터의 누적 거리), `source_index`. 누적 거리를 얻지 못하면 직접 내비게이션 데이터 준비 실패로 반환한다. REST의 구간 거리를 현재 위치로부터 거리라고 오해하지 않는다.

## 앱 내부 인터페이스 (설계안)
- `LocationSource`: 위도·경도·수신시각·정확도·가능할 때 방향/속도·LIVE/REPLAY 구분을 전달. 동현 담당.
- `NavigationController`: 단 하나의 활성 세션과 경로 버전 관리, 진행 거리·다음 안내·상태 계산. 연욱 담당.
- `VoiceGuide`: 현재 세션·버전·guide_id·안내 단계의 중복을 제거해 발화. 중지 시 큐 해제. 동현 담당.
- `RouteProvider`: 공급자 원본을 공통 경로로 변환, 서버/SDK 요청. 동현 담당. SDK 경로 변경 이벤트도 같은 계약으로 표시.
- `NavigationUiState`: 선택 경로, 위치 품질, 다음 행동/거리, 남은 거리, 추정시간·갱신시각, 상태, 오류를 묶음. 화면과 음성은 같은 상태 버전을 본다.

## 성장 모듈과 연결
김동현이 사용자·세션·완료 종류·REPLAY 여부를 확정해 성장 모듈에 전달하고, 양현경이 성장 계산·계정별 기록·세션당 한 번의 보상을 처리한다. 공통 서버·DB·API 변경과 성장 전용 모듈 변경은 서로 검토한다. 이 문서의 새 API와 필드는 미구현 초안이며 이번 변경은 담당 경계만 정리한다.

## 새 API 제안 (이름/필드는 첫 통합 전에 함께 확정)
| 요청 | 목적 | 검증 |
|---|---|---|
| POST /api/v1/navigation/sessions | 선택 경로·현재 위치로 안내 세션 생성 | 소유자, 경로 유효성, 실제 출발위치 |
| POST /api/v1/navigation/sessions/{id}/reroute | 현재 위치에서 남은 경로 재탐색 | 요청 ID, 이전 route_version, 위치 신선도·정확도 |
| POST /api/v1/navigation/sessions/{id}/finish | 도착 추정 또는 중단·사용자 종료 기록 | 토큰 소유자, completion_kind, 세션별 멱등성 |
| GET /api/v1/navigation/sessions/{id} | 본인 세션 요약 조회 | 다른 사용자 조회 금지 |

구현 시 기존 sessions API를 확장할 수도 있다. 이름만 새로 만들고 기존 성장 완료 API와 중복 보상하지 않는다. 앱은 매초 위치를 서버에 저장하지 않고 안내 진행은 기기 또는 SDK에서 처리하는 것을 기본으로 한다. 재탐색 시 필요한 최근 위치만 서버에 전송한다.

## 상태와 응답
IDLE → READY → NAVIGATING → ARRIVAL_CANDIDATE → FINISHED. 분기: LOCATION_UNCERTAIN, REROUTING, PAUSED, STOPPED, ERROR. 재실행은 자동 NAVIGATING이 아니라 다시 위치·경로를 확인한 READY로 간다.
상태와 네트워크 오류는 별도이며 NO_ALTERNATIVE는 실패가 아니다. 위치 불확실·통신 실패를 정상 안내로 위장하지 않는다. SDK 상태를 그대로 UI에 쓰기 전 우리 상태로 변환한다.

## 재탐색 응답의 경합
요청에 session_id, base_route_version, request_id를 넣는다. 결과가 도착했어도 세션이 종료됐거나 최신 요청이 아니면 폐기한다. 적용하는 순간 옛 음성 큐와 옛 진행 지점을 정리한다. 새 경로 표시와 guide 목록을 원자적으로 바꾼다.

## DB 초안의 추가 항목
기존 driveup_sessions에 nav_state, selected_route_id, current_route_version, location_source, completion_kind, started_at, finished_at, distance_summary, reward_event_key 같은 요약 필드를 검토한다. 원시 위치는 기본 장기 저장하지 않는다. 실제 SQL은 전용 DB에만 검토 후 적용한다.
실제 인증 토큰의 사용자와 세션 소유자를 비교한다. 경험치 증가와 완료 저장을 하나의 트랜잭션으로 묶고 UNIQUE(user_id, session_id, reward_type) 같은 중복 방지 제약을 둔다. 관리자키나 X-Demo-User는 실제 사용자 인증을 대체하지 않는다.

# 앱과 서버가 주고받는 약속

서버 주소는 PC 브라우저에서는 `http://127.0.0.1:8000`, Android 에뮬레이터에서는 `http://10.0.2.2:8000`입니다. 로컬 연습만 허용합니다.

| 요청 | 하는 일 | 누가 주로 연결하는가 |
|---|---|---|
| GET /health | 서버 상태와 demo/kakao 모드 확인 | 공동 |
| GET /api/v1/preferences | 성향 불러오기 | 동현 |
| PUT /api/v1/preferences | 성향 저장 | 동현 |
| GET /api/v1/places?q=검색어 | 장소 검색 | 동현 + 연욱 |
| POST /api/v1/routes/analyze | 후보 분석과 추천 | 동현 + 연욱 |
| POST /api/v1/sessions | 검색한 후보로 이용 기록 시작 | 동현 |
| POST /api/v1/sessions/{session_id}/finish | 연습용 자기보고 종료 저장, 0 XP | 동현 |
| POST /api/v1/navigation/sessions/{id}/finish | 회원 안내 종료와 해당 기록의 보상 조회 | 동현 + 현경 |
| GET /api/v1/growth | 경험치와 레벨/업적 불러오기 | 현경 |

## 단위
시간은 duration_sec(초), 거리는 distance_m(m), 위도는 latitude, 경도는 longitude입니다. Kakao로 요청할 때만 경도,위도 순서를 클라이언트 코드에서 맞춥니다.
성향은 left_turn, uturn, congestion 각각 0~4 정수입니다. 0은 부담 낮음, 4는 매우 높음입니다. max_extra_minutes는 0~30분 초기 범위입니다.

## 연습 사용자
X-Demo-User 헤더는 demo1, demo2, demo3 중 하나이며 생략 시 demo1입니다. 이 헤더는 **실제 로그인이나 권한 보호가 아닙니다.** Supabase 로그인 작업 때 검증된 토큰으로 바꿉니다.

## 추천 요청 예시
```json
{"origin":{"latitude":37.0,"longitude":127.0},"destination":{"latitude":37.03,"longitude":127.03},"preferences":{"left_turn":4,"uturn":4,"congestion":2,"max_extra_minutes":10},"scenario":"normal"}
```

## 응답에서 중요한 값
- mode: MOCK이면 가상 예시, REAL이면 실제 제공자 응답으로 계산한 값.
- status: OK, NO_ROUTE, NO_ALTERNATIVE, INSUFFICIENT_DATA 중 하나.
- search_id: 현재 사용자에게 저장된 검색의 번호. 이용 기록을 만들 때 필요합니다.
- `routes`에는 중복 제거 후 예상 시간이 가장 짧은 최대 세 경로가 부담 점수 오름차순으로 담깁니다. 점수가 같으면 예상 시간순으로 표시합니다. `fastest_route_id`는 초과시간 계산에 쓰며 `recommended_route_id`는 null입니다.
- 출발 전에는 사용자가 고른 `search_id`와 `route_id`로 안내를 시작합니다. 재탐색에서는 같은 목적지로 안내할 수 있는 전체 후보 중 예상 소요시간이 가장 짧은 경로를 적용합니다.
- `score_version=driveup-preference-v1`의 `burden_score`는 0~100점입니다. 좌회전·우회전·유턴·복잡 안내 횟수를 후보별 동일 척도로 환산하고 혼잡 지수와 함께 성향 점수로 가중평균합니다. 측정이 불충분한 항목은 전체 후보의 점수 계산에서 제외합니다. 설정된 항목을 모두 비교할 수 없으면 점수는 null이며 예상 시간순으로 표시합니다.
- `within_time_budget`, `max_duration_sec`, `allowed_extra_sec`는 기존 허용시간 기준을 사용합니다. 출발 전 비교에서 허용시간을 30분 이상 초과한 후보는 제외합니다. 30분 미만의 초과 후보는 초과시간과 함께 표시합니다.
- 실제 경로에 `road_mix`가 있으면 전체 경로 거리에 대한 `expressway_pct`(고속도로), `national_pct`(일반국도), `other_pct`(기타 도로), `unknown_pct`(미확인) 비율입니다. 네 값의 합은 100%입니다. 도로 분류를 확인하지 못한 후보에서는 필드가 생략됩니다.
- 실제 출발 전 경로의 `accident_hotspots`에는 [공공데이터포털 전국교통사고다발지역](https://www.data.go.kr/data/15029185/standard.do)의 기준연도와 경로가 통과하는 공식 영역 목록이 담깁니다. 2024년 자료는 보행어린이·보행노인·자전거 유형을 포함합니다. `distance_m`은 출발점에서 영역 진입점까지의 근사 거리이며 `latitude`, `longitude`는 경로가 그 영역에 처음 진입하는 지점입니다. 회원 안내 응답의 선택 필드 `accident_hotspot_distances_m`은 같은 경로에서 음성 안내에 쓸 구간 진입 거리 목록입니다. 빈 목록은 공개 영역과 겹치는 곳이 없는 경우이며 정보가 없을 때는 필드가 생략됩니다.
- `collection.visible_candidate_count`는 표시 후보 수, `within_time_budget_count`는 그중 허용시간 이내인 후보 수, `final_recommendation_count`는 점수가 산출된 후보 수입니다.
- reason / warnings: 실제 비교 근거와 주의사항.

## 이용 완료 순서
연습에서는 분석 응답의 `search_id`와 후보 ID로 `POST /api/v1/sessions`를 호출합니다. 완료 요청은 **같은 `session_id`**로 보내며 자기보고 종료의 `awarded_xp`는 0입니다. MOCK 검색도 0 XP입니다.

회원 안내에서는 인증된 계정의 `POST /api/v1/navigation/sessions/{id}/finish`가 서버에서 확인한 종료 기록을 저장합니다. LIVE 도착 추정은 선택한 목적지 70m 이내의 최신 위치(정확도 20m 이내)로 확인하며 기본 20 XP, 재생과 중단은 0 XP입니다. 같은 완료를 재시도하거나 주행 기록에서 열면 처음 저장한 `awarded_xp`를 다시 표시합니다. 누적 XP는 한 번만 증가합니다. 완료 상태의 `reward_status`는 `AWARDED` 또는 `NO_REWARD`이며 이전 서버의 기록은 `NOT_CONNECTED`일 수 있습니다. 계정의 첫 일반 REAL 검색은 별도로 5 XP를 적립합니다.

## 실패 처리
400 잘못된 연습 사용자/시나리오, 404 내 기록에서 찾지 못함, 409 같은 검색에서 이미 다른 경로 선택, 422 입력값 오류, 502 외부 연결 실패, 503 연습용 실패입니다. 프론트는 실패하면 안내와 재시도를 제공하고 이전 성공 값을 현재 결과처럼 보여주지 않습니다.

기계가 읽는 요청 규격은 `docs/openapi.json`에 있습니다. 실제 실행 후 `/docs`에서 확인합니다. 응답 예시는 임의 계약이 아니라 현재 서버 결과를 기준으로 갱신합니다.

## 내비게이션 범위 변경

회원 기록의 `driven_distance_m`은 현재 위치로 안내받는 동안 GPS로 측정한 누적 거리(m)입니다. 같은 안내에서 경로를 재탐색해도 합계를 이어갑니다. 신호가 끊긴 구간과 비현실적인 위치 도약은 더하지 않으며, 누락 구간이 있으면 `driven_distance_partial`이 참입니다. 측정 표본이 없는 이전 기록과 가상 이동의 값은 `null`입니다. 기존 `distance_m`은 안내 원본 검증에 사용하는 경로 계획값입니다. `supports_distance_samples`가 참이면 앱은 현재 경로 버전으로 `/samples`를 전송합니다. 재탐색 후의 표본은 거리 집계에만 반영됩니다.

`docs/openapi.json`은 시작 서버의 정적 규격입니다. 회원 안내는 인증과 회원 내비게이션을 설정한 서버에서 호출할 수 있습니다. [회원 실행 및 성장 규칙](growth_handoff_20261117.md)을 참고하세요. 앱의 좌표 필드는 `latitude`와 `longitude`입니다.

## 팀 테스트 연결 확장
`GET /api/v1/preview-status`: server_version, updated_at, summary, latest_app_version_code, latest_app_version_name을 반환합니다. 앱 버전 알림은 설치를 자동 수행하지 않습니다.
`run_team_server.py`로 실행한 팀 모드에서는 `/health` 이외의 모든 요청에 `X-DriveUp-Team-Code`가 필요하며, 누락·오류는 401입니다. 사용자 ID는 코드에서 결정하고 X-Demo-User 값은 무시합니다. 개인 코드는 private/team-codes.json에만 저장합니다. 기존 로컬 연습 모드와 구분합니다.

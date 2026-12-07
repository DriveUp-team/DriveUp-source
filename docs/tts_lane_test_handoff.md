# 차로 사전 TTS 테스트 인계

2026-12-01 갱신 · 작업 브랜치 `codex/tts-lane-preparation` · 최초 기준 `bf60bcc`

## 12월 1일 문구 변경

운영 통합에서 좌회전·우회전 문장을 각각 “좌회전 차로를 확인해 주세요.”, “우회전 차로를 확인해 주세요.”로 변경했다. 유턴 문구와 발화 거리·중복 방지·버전 처리는 유지한다. 운전자가 차로를 확인하도록 안내합니다. 기존 선택 경로의 회전 정보로 문장을 만들며 물리 차로의 존재·변경 가능 여부를 새로 검증하는 기능은 추가하지 않았다. 물리 차로를 검증할 수 없는 상황에서는 차로 변경을 지시하지 않는다. 운영 배포·실기기 검증은 별도다.

## 11월 29일 변경: 차로 번호 없는 준비 안내

사용자 요청으로 생성하는 준비 문장에서 차로 번호와 즉시 차로 변경 지시를 제외했다. 차로 자료가 없어도 기존 선택 경로의 공식 회전 유형(1/2/3)으로 다음 문장을 사용한다.

- 좌회전: “좌회전 차로를 확인해 주세요.”
- 우회전: “우회전 차로를 확인해 주세요.”
- 유턴: “유턴 가능 차로를 확인하고 준비해 주세요.”

기존 공급자 회전 원문·거리 안내 뒤에 붙이며 사전 거리 기준은 웹 180m, Android 200m를 유지한다. 다른 회전 유형을 문구만 보고 위 유형으로 추측하지 않는다. 이 문장은 현재 위치에 해당 차로가 존재한다거나 지금 차로 변경이 가능하다는 뜻이 아니다. 근접 안내·중복 방지·버전 변경·위치 불확실·종료 처리를 유지한다. 기존 검증 차로 어댑터 입력도 준비 문장에 번호를 생성하지 않는다. 공급자 원문은 임의로 수정하지 않으므로 원문 자체의 번호·규제 조건은 별개다.

이 단순 준비 안내에는 추가 지도 API·원본 ZIP이 필요하지 않다. 아래 정밀 차로 자료 조사·연결 절차는 향후 실제 차로 번호·생성 위치를 다시 도입할 때의 보류 작업이다. Android 변경은 팀에 배포하는 V4 디버그 APK의 LIVE 안내와 저장 경로 재생이 공유하는 엔진에 적용된다. 실제 음성 청취와 실주행 검증은 별도다.

11월 29일 실행: `pnpm check`, `node qa/lane-preparation.cjs`(합성 104항목), `node qa/lane-captured-route.cjs`(기존 저장 경로+가상 위치·무음 음성 대역 12항목), 수정 TS/QA의 Prettier 검사 통과. 외부 공급자 호출 0회다. 최신 상대경로 웹 자산 생성 후 Android `testDebugUnitTest assembleDebug --offline --no-daemon --console=plain`도 통과했다. 이번 변경은 실기기에서 청취하거나 운영 서버에 배포하지 않았다.

## 공유 범위와 현재 동작

웹 회원 안내 엔진과 Android V4의 LIVE·REPLAY 공통 엔진에 차로 사전 안내 입력·발화 처리를 추가했다. 검증된 준비 구간을 받으면 최대 500m 전부터 안내할 수 있다. 500m는 시험 초기값이다. 11월 29일부터 해당 경로도 차로 번호를 생성하지 않는 준비 문장을 사용한다. 검증된 입력이 목표 차로가 아직 존재하지 않음을 나타내면 “해당 차로가 생긴 뒤”를 붙인다.

**실제 차로 데이터를 공급하는 제품 어댑터는 아직 없다.** 기본 입력은 비어 있어 일반 회전 안내를 유지한다. 자료 대조 도구의 `lane_tts_ready`도 항상 `false`이며, 비교 성공만으로 차로 변경 발화를 활성화하지 않는다. 기존 추천 계산·선택 경로·공통 HTTP API·DB는 변경하지 않았다. 기기의 현재 차로를 알아내는 기능이 아니다.

GitHub Push는 운영 배포가 아니다. Android 팀 APK에서 LIVE는 위치와 경로가 일치한 뒤 음성을 시작한다. 실제 기기 음성 청취·실주행 검증은 미완료다.

## 코드 위치와 연결점

- 웹: `frontend/src/navigation/lanePreparation.ts`, `BrowserMemberGuidance.setLanePreparations(attemptId, items)`.
- Android: `android/app/src/debug/java/com/driveup/app/diagnostics/LanePreparation.kt`, `ReplayAutoGuidance.setLanePreparations(request, values)`.
- 지도 관측 결합: `backend/app/ngii_lane_context.py`.
- 저장 경로 대조: `scripts/check_lane_route_alignment.py`.
- 서울 C-ITS CSV 품질 점검: `scripts/audit_seoul_lane_data.py`. 서울 전용이며 전국 공급자가 아니다.

두 안내 입력은 기기 내부 계약이다. `searchId`, `routeId`, `routeVersion`, `guideId`, `targetName`, `laneNumbers`, `preparationStartIndex`, `laneStartIndex`를 사용한다. 웹은 활성 attempt ID, Android는 활성 ReplayToken도 대조한다. 준비 시작은 마지막으로 혼동 가능한 분기를 지난 지점이어야 한다. 공급자에서 이 사실을 확인한 어댑터만 입력해야 한다. 임의 번호를 넣어 실제 데이터 연결로 보고하지 않는다.

성긴 경로 좌표에서는 `window.start/laneStart/end`의 `{segmentIndex, fraction}`을 사용할 수 있다. **같은 선택 geometry**의 선분 번호와 비율이며 새 정점을 삽입하지 않는다. 각 기기의 기존 거리 계산으로 변환하고 위치 오차 범위 전체가 준비 구간 안에 있을 때만 발화한다. 선형의 대응 구간을 차로 생성 위치나 차로 변경 허가 구간으로 대신 사용하지 않는다.

다른 경로·버전, 충돌하는 차로 입력, 잘못된 번호·구간, 위치 불확실에서는 차로 지시를 하지 않는다. 근접 회전 안내를 유지하고 단계별 중복 발화를 막는다. 경로 교체·종료 시 옛 차로 입력과 음성을 폐기한다. 공급자 안내 원문에 차로 내용이 있으면 목표 지점의 정보로 예고할 수 있지만, 이를 구조화된 차로 번호·시작 위치로 변환하지 않는다. ‘교차로’만 있는 문구는 해당하지 않는다.

## 팀원이 실행할 검사

저장소 루트에서:

```sh
uv sync --project backend --locked
uv run --project backend pytest backend/tests/test_ngii_lane_context.py backend/tests/test_lane_route_alignment.py backend/tests/test_seoul_lane_source_audit.py -q
```

`frontend`에서:

```sh
pnpm install --frozen-lockfile
pnpm check
# Linux에서 시험 브라우저가 없을 때만 준비
pnpm exec playwright install --with-deps chromium
node qa/lane-preparation.cjs
```

웹 QA는 자체 로컬 서버·합성 위치·무음 음성 대역을 사용하며 실제 API를 호출하지 않는다. 새 QA는 GitHub Frontend checks에도 추가했다. 검증된 입력을 가정한 문장·시점 검사이며 실제 지도 데이터 검증을 대신하지 않는다.

Android는 JDK 17·SDK 36과 개인 `local.properties`를 준비하고, `frontend`에서 `pnpm exec vite build --base=./ --outDir ../android/app/src/main/assets/ui-preview`를 실행한 뒤 `android`에서 `gradlew.bat testDebugUnitTest assembleDebug --offline --no-daemon --console=plain`을 실행한다. 최초 의존성이 없는 환경은 offline 빌드를 바로 실행할 수 없다. 기존 비공개 fixture가 없으면 해당 검사는 건너뛰며 성공으로 세지 않는다.

## 실제 자료를 확보한 뒤 할 작업

1. 정밀도로지도 ZIP의 좌표계·레이어·속성·자료 기준일·포함 지역을 확인한다. 현재 도구는 **ZIP/SHP를 직접 읽지 않는다.** 배포본의 필드와 코드표를 확인한 뒤 변환기를 작성해야 한다. 파일명이나 비슷한 필드명을 가정해 넣지 않는다.
2. 현재 대조 입력은 명시적인 EPSG:4326 `FeatureCollection` JSON이다. 차로 A2_LINK, 노드 A1_NODE, 경계 B2_SURFACELINEMARK, 노면표시 B3_SURFACEMARK, 표지 B1_SAFETYSIGN에 대응하는 실제 필드를 확인해야 한다. 내부 처리는 EPSG:5179로 거리 비교한다. `numberMatched`·`numberReturned`와 실제 개수가 일치하지 않으면 조회 완전성을 확정하지 않는다.
3. 기존 카카오 원본 응답과 선택 후보·안내 지점을 정확히 지정해 아래 도구로 비교한다. 서로 다른 공급자에서 출발·도착지만 같다는 것은 경로 일치가 아니다.

```sh
uv run --project backend python scripts/check_lane_route_alignment.py --response private/lane-trial/response.json --lanes private/lane-trial/lanes.json --guide-index 1 --nodes private/lane-trial/nodes.json --boundaries private/lane-trial/boundaries.json --marks private/lane-trial/marks.json --signs private/lane-trial/signs.json --replay-output private/lane-trial/replay.json
```

폴더·파일은 팀원이 별도로 준비한다. `--guide-index`는 정규화된 guides의 0 기준 인덱스이며, `1`은 예시다. 후보는 기본 0번이므로 다른 선택 후보는 `--route-index`를 지정한다. 출력은 비공개 `private/` 아래의 새 파일로만 만들 수 있고 기존 파일을 덮어쓰지 않는다. 관측 결과의 연구 후보는 그대로 TTS에 주입하지 않는다. 91 이상의 포켓 식별자를 ‘91차로’로 읽지 않는다.

4. 같은 경로의 차로 번호·전체 회전 가능 차로·물리적 생성 위치·중간 분기·차로 경계·차량/시간별 이용 제한·현재 도로 상태를 확인한다. 앞선 안성 실제 표본은 규제표지 세부 코드 등이 누락돼 안내 활성화 조건을 충족하지 못했다. 그 누락을 전국 모든 자료의 상태로 일반화하지 않는다.
5. `frontend`에서 `DRIVEUP_PRIVATE_LANE_TRIAL`을 준비한 replay JSON 경로로 설정하고 `node qa/lane-captured-route.cjs`를 실행한다. 이 검사는 **후보가 있지만 아직 승인되지 않은 자료**의 일반 안내 유지·차로 지시 차단 검사다. 현재 `lane_tts_ready=false`를 요구하며, 향후 실제 승인 어댑터의 양성 검사는 별도로 필요하다. 위치와 음성은 시험 대역이므로 실제 주행이 아니다.

원본·위치·응답·재생 파일은 Git에 올리지 않는다. 파일 다운로드 신청 화면에 무단배포·해외반출 제한이 표시됐으므로 팀원 전달 및 Google Cloud 등 서버에서의 보관·처리 가능 조건을 확인한 후 이동한다. 공개 지도 조회 성공은 운영 API의 이용 계약·쿼터·갱신 보장을 뜻하지 않는다.

## 공급자 검토와 남은 부분

- 카카오 REST 공개 규격만으로 차로별 추천·물리적 시작 위치를 확보하지 못했다. 기존 선택 경로는 유지한다.
- 카카오 SDK `KNLane.location`은 차로 정보 **종료** 위치다. 시작 위치로 사용할 수 없다. `laneInfos` 등의 차로 정보는 있지만 기존 REST 선택 경로 인계·미래 접근 구간·자체 음성·웹/서버 재사용 조건은 확인이 필요하다.
- 정밀도로지도는 무료 SHP 자료로 공개되지만, 전국 모든 도로의 필수 정보 충족·최신성을 확인하지 못했다. 필요한 실제 원본 확보·변환·검증·갱신 방식 확정이 남아 있다.

공식 문서: [카카오 REST](https://developers.kakaomobility.com/guide/navi-api/directions), [카카오 차로](https://developers.kakaomobility.com/reference/android-ui-ref-kotlin/class-KNLane.html), [정밀도로지도](https://www.data.go.kr/data/15059912/fileData.do).

## 검증 범위

공유 직전 `backend/.venv/Scripts/python.exe -m pytest backend/tests -q`에서 전체 189개 통과, `pnpm check`의 타입 검사·웹 빌드 통과, 웹 합성 QA 88항목·실제 저장 경로+합성 위치 재생 12항목 통과, 수정 TS/QA의 Prettier 검사 통과를 확인했다. 재생은 외부 공급자 호출 0회·차로 변경 발화 0회였다. Android `testDebugUnitTest assembleDebug --offline --no-daemon --console=plain`은 성공했으며 단위 검사 작업은 변경이 없어 기존 결과를 재사용했다. 앞선 단위 검사 결과는 총 243개 중 233개 통과·기존 비공개 fixture 누락 10개 건너뜀이었다. 실제 차로 어댑터 연결·운영 배포·실기기 음성·실주행은 검증되지 않았다.

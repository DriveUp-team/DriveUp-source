# 성장 기능 인계와 검증

양현경 담당: XP 계산·계정별 저장/조회·아바타 단계·업적·보상 중복 방지.
2026-11-17의 `main` 위에 #11의 성장 기능과 #5 `a8f948a`의 회원 서버 실행 코드를 결합한 로컬 통합본이다.
웹·Android 화면의 기준은 #9가 병합된 `main`이다. 회원 서버는 #5의 경로 비교·저장 안내·인증을 사용한다.

## 4.0.82 현재 지급 규칙

계정의 첫 경로 검색은 한 번만 +5 XP다. 처음 선택한 경로로 실제 도착하면 +20 XP와 검증된 구간 보상을 한 번에 정산한다. 실제로 새 경로가 적용된 뒤 도착하면 주행 완료 횟수와 기록만 남고 주행 XP는 0이다. 재탐색 요청이 실패해 기존 경로로 계속 주행하면 지급 자격을 유지한다.

회원 앱은 주행이 끝난 뒤 결과와 기록에서 지급 내역을 보여준다. 회전·합류는 +2, 관리기관 자료로 확인된 비보호 좌회전·무신호 교차로는 +4, 구간 전체의 제한속도 준수는 +5다. 같은 통과에서 회전 종류끼리나 속도 종류끼리는 중복 지급하지 않는다. 속도 보상에는 기기가 측정한 속도와 그 정확도가 모두 필요하다. 기존 기록은 저장된 총액을 그대로 표시한다.

보호구역은 양천구의 양원초교 주변 보행자우선도로 두 구간을 포함한다. 비보호 좌회전은 아래 교차로 자료의 유효한 표지와 대조한다. 기본 자료에는 무신호 교차로가 없다.

## 2026년 11월 17일 통합 당시의 지급 규칙

| 기록 | XP | 완료 횟수 |
| --- | --- | --- |
| 계정의 첫 REAL 경로 후보 수신 | +5, 계정당 1회 | 증가 없음 |
| 서버에서 최근 위치를 확인한 LIVE 안내의 도착 추정 완료 | +20 | +1 |
| 재생·MOCK·중단·시작 전 취소·확인 불가 | 0 | 증가 없음 |
| 같은 세션/완료의 재요청 | 추가 0 | 증가 없음 |

- 구간 배점은 좌회전/우회전/합류 2, 비보호좌회전/무신호교차로 4,
  일반 제한속도/어린이보호구역 속도 준수 5 XP다. 제품 정책 초안이며 과학적으로 검증된 배점이 아니다.
- 실제 통과·구역·차속 판정은 이 PR에서 구현하지 않는다. 현재 회원 안내 입력에는 해당 기록이 없어
  구간 보상을 지급하지 않는다. 경로의 회전 개수나 공급자 교통속도를 실제 통과·개인 차속으로 사용하지 않는다.
- 동일 통과 ID의 일반/복합 회전은 큰 배점 하나, 일반 속도/어린이보호구역은 5점 하나만 인정한다.
  다른 통과 ID는 누적하며 XP 상한과 일일 제한은 없다.
- 연습용 `/api/v1/sessions/{id}/finish`는 0 XP로 종료한다. 회원 안내는 인증된 내비게이션 종료 API에서 처리한다.

## 단계·업적·저장

- 0/100/250/450 XP에서 새싹/입문/탐험/경험으로 자동 변경하며 XP는 차감하지 않는다.
  450점 이후도 XP를 누적한다. 웹 성장 화면은 숫자 레벨 대신 아바타 이름을 표시한다.
- 첫 REAL 검색, 첫 도착 추정 완료, 완료 5회·10회·이후 5회 단위 업적을 계산한다. 업적 추가 XP는 없다.
- 프로필의 XP·완료 횟수를 계정별로 저장하며 단계·업적은 같은 저장값에서 재구성한다.
  기존 `/growth` 응답 필드 `xp`, `level`, `avatar_stage`, `completed_sessions`, `achievements`, `notice`를 유지한다.
  100개를 넘는 누적 업적도 웹에서 읽을 수 있도록 성장 응답 검증의 목록 개수 제한만 제거했다.
- `growth_first_search_rewards`, `growth_finish_records`, `growth_member_rewards`에 지급 근거를 저장한다.
  회원 종료 상태·완료 ID·보상·누적 XP는 같은 SQLite 트랜잭션에서 저장한다. 원장에는 원시 GPS가 없다.

## 회원 안내 연결

- `/api/v1/growth`는 기존 Supabase 인증이 확인한 계정의 저장값을 조회한다. 회원의 연습용 자기보고 종료 요청은 409를 반환한다.
- 회원 내비게이션은 저장된 REAL 경로의 소유권과 버전을 확인한다. 도착 추정 전에 NAVIGATING 상태의 LIVE 안내와 최근 위치 3개를 확인한다. 운전 여부나 안전운전 실적은 판단하지 않는다.
- 종료 시 XP는 한 번만 적립된다. 종료 재시도와 주행 기록 조회는 처음 저장한 보상을 반환한다. `AWARDED`는 적립 XP, `NO_REWARD`는 0 XP를 나타낸다. 이전 종료 기록에 원장이 없으면 `NOT_CONNECTED`로 표시한다.
- 처음 성공한 일반 REAL 검색에 5 XP를 지급한다. 기존 회원 서버에서 보상 없이 저장한 검색은 소급 지급하지 않으며, 통합 뒤 첫 보상 대상 검색에서 적립한다. 재탐색과 REPLAY는 검색 보상 대상에서 제외한다.
- 기존 DB의 잔액과 완료 기록은 그대로 읽는다. `ABORTED`는 시작 전 취소도 포함하므로 0 XP다. 회전 통과와 속도 판정 데이터를 확보하면 구간 보상을 별도로 연동할 수 있다.

## 로컬 회원 서버 실행

루트의 Git 제외 `.env`에 `DRIVEUP_MODE=kakao`, `DRIVEUP_AUTH_MODE=supabase`, `DRIVEUP_MEMBER_NAVIGATION=1`, `DRIVEUP_DB_PATH`와 기존 팀용 Supabase·카카오 설정을 넣는다. 로컬 확인에는 별도 테스트 DB 경로를 사용한다.

```powershell
uv run --project backend --locked python scripts/run_server.py --port 8031
```

웹은 기존 공개 설정을 `frontend/.env.local`에 준비한 뒤 `RUN_MEMBER_FRONTEND.ps1 -BackendRoot .`로 이 서버에 연결한다. Android의 로컬 로그인 복귀와 APK 빌드는 [회원 연결 안내](110_android_member_integration_20261109.md)를 따른다. 회원 서버가 이 폴더에 있으므로 `-BackendRoot`에도 이 폴더를 지정한다.

## Android HTTPS 성장 조회

`scripts/run_shared_web.py`는 `DRIVEUP_MOBILE_ACCOUNT_PREVIEW=1`과 `DRIVEUP_MOBILE_NAVIGATION=1`로 실행할 때 `GET /mobile-account/api/v1/growth`를 같은 PC의 회원 API 포트 `8011`로 전달한다. 배포에서 사용 중인 HTTPS 주소는 `DRIVEUP_SHARED_ORIGIN`으로 지정한다. 게이트웨이는 로컬 포트 `8020`에서 실행한다.

게이트웨이는 Bearer 인증 헤더를 전달하고, 회원 API가 Supabase에서 검증한 계정의 성장 값을 반환한다. 배포 후 정상 계정으로 요청해 200 응답과 계정의 XP를 확인한다. 인증 없이 같은 요청을 보냈을 때 401이어야 하며 응답은 `Cache-Control: no-store`를 포함한다. 기존 App Link와 운영 서버에 적용한 뒤의 검증은 별도로 진행한다.

## 개발 화면 실행

`backend`에서 Python 의존성을 준비하고:

```powershell
.\.venv\Scripts\python.exe -c "from pathlib import Path; import uvicorn; from app.main import create_app; uvicorn.run(create_app(Path('data/growth-preview.db'), 'demo'), host='127.0.0.1', port=8001)"
```

별도 터미널의 `frontend`에서 `pnpm install --frozen-lockfile`, `pnpm dev`.
`http://127.0.0.1:5173/?growthPreview=1`에서 연습 사용자 1~3, 저장값 재조회, MOCK 0, 재요청 0을 확인한다.
이 화면은 DEV 전용이며 Android·소셜 로그인 진입 코드를 대체하지 않는다.
일반 로그인 사용자의 성장 화면은 기존 `ConnectedGrowth`/`useGrowthSnapshot` 연결을 유지한다.
`X-Demo-User`는 실제 인증이 아니다. 네 단계 그림은 아직 연결하지 않았으며 기존 병아리를 사용한다.

## 로컬 통합 재현

```powershell
uv run --project backend --locked pytest backend/tests -q
uv run --project backend --locked python scripts/run_member_ui_fixture.py --backend-root .
# 다른 터미널에서
uv run --project backend --locked python scripts/check_member_live_contract.py
```

HTTP 검사는 실제 FastAPI·SQLite에 합성 인증·경로·위치를 입력해 처음 REAL 검색, 재탐색, LIVE 완료, 재시도, 재생, 취소와 계정 격리를 확인한다. 팀 서버·외부 로그인·실도로 GPS·실기기 검증은 별도다.

## 2026-12-03 교차로 통과 XP 자료

지자체가 공개한 도로안전표지 중 지시표지 329, 설명 ‘비보호좌회전’, 도로노선방향 03(양방향)으로 일치하는 자료를 사용한다. 2026-12-03에 조회한 표준데이터 내보내기 50,000행에서 최근 183일 이내의 비보호좌회전 표지 401건을 추렸다. 관리기관은 김해시, 양주시, 이천시, 부산 남구다. 행마다 조사 기준일과 기관, 원문 URL이 있다. [전국도로안전표지표준데이터](https://www.data.go.kr/data/15028194/standard.do)

업데이트는 저장소 루트에서 `python scripts/import_junction_signs.py backend/app/junction_controls.csv`를 실행한다. 경로의 진입 도로명과 좌회전 안내 위치를 대조한 뒤, 최초 경로에서 확인한 통과를 도착 후 정산한다. 방향이 불분명하거나 유효기간이 지난 표지는 제외한다.

추가 공식 기록을 적용할 때 `DRIVEUP_JUNCTION_CONTROLS_FILE`은 기본 자료를 **대체**하는 UTF-8 CSV 전체 파일이다. 열 이름은 기본 CSV와 같다. `kind=unsignalized`에는 당국이 해당 교차로의 무신호 운영을 명시한 자료를 사용한다. `road`는 진입 도로명, `direction`은 해당 진입로 양방향을 명시한 `both` 또는 진행방위(정북 0도, 시계방향), `longitude/latitude`는 교차점의 WGS84 좌표, `as_of`는 자료 기준일이다. 단순 신호등 목록의 누락이나 학교 주소만 있는 행은 근거로 쓰지 않는다. 자료 교체 후 회원 서비스를 재시작하면 새 파일이 적용된다.

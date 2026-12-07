# 회원 백엔드와 현재 화면의 로컬 연결

2026-11-09 로컬 검증 기록이다. 당시 프론트 기준은 main `de90715`(PR #8), 회원 백엔드는 인계 커밋 `a8f948abd516eabdefbe1b03db0d39387d129d78`이다. 회원 기능을 실행하려면 별도 체크아웃의 인계 백엔드를 사용한다. 이후 Android 통합과 실기기 검증은 [110번 문서](110_android_member_integration_20261109.md)와 [112번 문서](112_member_phone_fixes_20261110.md)에 기록했다.

## 연결한 흐름

- 기존 시작 화면의 Google/Kakao OAuth → 검증된 Bearer → 회원 성향 조회·저장·장소 검색·실제 경로 비교. 로그인 실패를 예시 데이터로 바꾸지 않는다. 예시 버튼은 별도 선택이다.
- 로그인 후 `preview-status.member_navigation`을 확인한 서버에만 회원 안내 기능을 노출한다.
- 선택 경로 → 같은 시작 request_id로 REPLAY 안내 생성 → 저장된 전체 안내·경로 버전 검사 → 명시적 재생 시작과 matched → 명시적 안내 종료 → 회원 기록.
- 가상 재생 끝에서는 화면을 유지한다. 사용자가 안내 종료를 눌러야 종료 요청을 보낸다. 종료 응답 실패 시 같은 안내 ID·최초 종료 종류로 재시도한다.
- 기록 탭은 회원 서버의 페이지별 기록을 읽고 지난 결과를 다시 연다. 복귀 시 미종료 안내를 조회하지만 위치·음성을 자동으로 시작하지 않는다. REPLAY는 명시적으로 재개하고 LIVE 미종료 안내는 확인·중단만 제공한다.
- 거리·시간은 선택 경로의 계획값이다. REPLAY는 실제 주행이나 보상으로 표시하지 않는다. 성장 결과는 `NOT_CONNECTED`이며 경험치·레벨·아바타 정책을 새로 정의하지 않는다.

## 현재 범위

회원 UI의 주행 시작은 **브라우저 가상 재생**이다. 기존 Android debug 위치/TTS 브리지를 새 회원 세션 API로 교체한 것이 아니다. API 클라이언트는 LIVE 시작 확인·재탐색·도착 종료 계약도 지원하지만, 실제 Android 위치·지도·음성·백그라운드 서비스와의 연결 및 실기기 주행 검증은 남아 있다. 브라우저 지도는 전체 경로 보기이며 Android의 진행 방향 고정·지도 회전 기능과 구분한다.

기존 첫 화면·예시 재생·로컬 기록·아바타 화면은 유지한다. 전체 아바타 기능은 양현경 담당이고 최종 XP·레벨 기준과 단계별 디자인은 전달받아 별도로 적용한다.

## 실행

1. 백엔드 인계 커밋의 별도 폴더를 준비하고 ZIP의 `.env`를 그 루트에 둔다. 새 파일이 기존 설정을 덮어쓰지 않도록 확인한다. ZIP의 `frontend.env.local`은 이 폴더의 `frontend/.env.local`에 둔다. 모두 Git 제외다.
2. 백엔드 폴더에서 의존성을 설치하고 실행한다.

```powershell
uv sync --project backend --locked
uv run --project backend python scripts/run_server.py --port 8031
```

3. 이 프론트 폴더에서 의존성을 설치한 뒤 실행한다.

```powershell
pnpm --dir frontend install --frozen-lockfile
.\RUN_MEMBER_FRONTEND.ps1 -BackendRoot '백엔드 체크아웃의 절대 경로'
```

접속: `http://127.0.0.1:5173`. 개발 서버의 `/account`가 8031로 프록시된다. `/auth-check/config`는 루프백에서만 Supabase URL·publishable key 두 공개 항목을 읽는다. REST/Native 키를 웹에 반환하지 않는다. 운영 배포용 인증 설정 엔드포인트가 아니며 정적 배포에는 별도 구성이 필요하다.

OAuth 제공자·복귀 URL·지도 도메인은 서비스 콘솔 설정을 따른다. 이 작업에서 해당 설정을 바꾸지 않았다. 사용자 토큰은 브라우저 메모리에만 존재하여 페이지 새로고침 후에는 다시 로그인한다. 서버의 성향·주행 기록은 같은 DB와 계정에 유지된다.

## 검증 기록

- 인계 백엔드 별도 체크아웃: 419 통과·43 건너뜀·기존 경고 2, 실패 0. 건너뛴 항목은 비공개 저장 입력 부재이며 인계 작성자의 420/42 결과와 구분한다.
- `qa/member-auth.cjs`, 기존 `auth-session.cjs`, `social-auth.cjs`, `email-auth.cjs`: 인증 경계·401·계정 전환·공개 설정 허용 목록 검사.
- `qa/member-navigation.cjs`: API 응답 계약·버전·취소·재시도·REPLAY/성장 구분.
- `qa/member-history-ui.cjs`, `qa/member-guides-ui.cjs`: 기록 실패/재시도·상세·페이지 추가·저장 안내·명시적 종료, 360/390/768px 확인.
- `qa/member-integration.cjs`: 실제 FastAPI/SQLite에 54회 HTTP 요청. 성향 저장, 검색·분석·선택 경로, 회원 REPLAY 시작·종료·기록, 종료 성공 응답 유실 뒤 같은 완료 ID 재시도, 재로그인 복구와 다른 계정 차단 확인. 인증 제공자·경로는 합성 대역이며 외부 호출을 차단했다.

검사 결과·화면은 Git 제외 `reports/member-integration-20261109/`에 둔다. 자동 검증의 토큰은 공개된 합성 값이며 실제 회원 서버에서 사용할 수 없다.

## 실제 회원 연결 확인

사용자가 카카오로 로그인한 뒤, 같은 로컬 회원 서버에서 브라우저 UI로 다음을 확인했다.

- 회원 성향 저장 후 재조회: 기존 네 필드와 선택 성향 유지.
- 실제 카카오 지도 타일, 공개 장소 검색, 한경국립대학교 안성캠퍼스 → 안성시청의 실제 두 후보 비교.
- 추천 후보 선택: 계획 2.6km·6분, 좌회전 2회. 선택한 경로의 저장 안내 10개를 받아 REPLAY 시작.
- 가상 진행률 100%에서도 안내 화면 유지 → 사용자의 안내 종료 동작 → 서버에 가상 이동 종료 기록 저장.
- 주행 기록 목록 재조회 → 같은 결과 상세 열기, 계획값·가상 이동 보상 제외 확인.

실제 공급자와 회원 인증을 사용한 연결 확인이며, 위치 입력은 가상 재생이었다. 실제 GPS 이동·한국어 음성 청취·Android APK·실도로 주행을 검증한 것은 아니다.

기존 화면 회귀 검사 `screen-back`, `trip-result`, `trip-history-store`, `check`, `local-pages`, `guidance-layout`도 통과했다. 안내 레이아웃은 320×640·390×700·844×340에서 점검했다.

## 통합 검증 재현

```powershell
# 인계 백엔드의 Python 환경으로 실행. 임시 DB·루프백·외부 호출 차단.
python scripts/run_member_ui_fixture.py --backend-root '백엔드 체크아웃의 절대 경로' --port 8032
# 별도 터미널
.\RUN_MEMBER_FRONTEND.ps1 -BackendRoot '백엔드 체크아웃의 절대 경로' -BackendPort 8032 -FrontendPort 5174
# frontend/에서
node qa/member-integration.cjs
```

통합 검사는 `X-DriveUp-Test-Fixture: synthetic-only` 응답을 요구한다. 실제 회원 서버에 이 검사를 보내지 않는다. 실회원 로그인·공급자 지도와 실제 주행 검증은 자동 대역 검사와 따로 기록한다.

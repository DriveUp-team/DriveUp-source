# AWS 소스와 최신 main 로컬 통합 — 2026-11-18

## 작업 위치와 기준

- 로컬 폴더: `C:/Users/yeonu/Documents/Codex/DriveUp_aws_oracle_integration_20261118`
- 브랜치: `codex/aws-oracle-integration-20261118`
- 기준 main: `6657c64f8e752ac1292eed517efdd885c567f461` — PR #14 포함. 작업 중 원격 main을 다시 조회해 같은 SHA임을 확인했다.
- AWS 원본: `DriveUp-AWS-Oracle-Handoff-20261117-220016.zip`. 수집 시각은 `2026-11-17T13:00:20.077011+00:00`이다. 이 배포 복사본에는 Git 메타데이터가 없으므로 특정 배포 커밋이라고 단정하지 않는다.
- ZIP CRC와 상대경로, 소스 manifest 76개 파일의 SHA-256을 확인했다. 비교용 원본은 Git 제외 `.handoff/`에 보관했다.
- 운영 서버 접속·변경, 운영 DB 사용, 외부 인증/경로 API 호출, GitHub push/merge, Oracle 배포를 수행하지 않았다. 통합 변경은 이 로컬 작업 트리에 있다.

## 통합한 동작

| 영역 | 최종 동작 |
|---|---|
| 회원 성장 | main의 회원 인증·성장 저장을 유지한다. 첫 REAL 검색 +5, 서버가 확인한 LIVE 도착 +20을 각각 중복 지급하지 않는다. REPLAY·MOCK·취소는 0이다. |
| 기존 DB | 기존 XP와 회원 안내 기록을 보존하고 성장 테이블을 추가한다. 예전 완료 기록에 새 보상을 소급 지급하지 않는다. |
| 게스트 | AWS 설치별 토큰, SQLite 호출 한도와 전체 한도를 유지한다. 게스트 검색은 XP를 지급하지 않는다. 팀 코드/회원 인증과 게스트 토큰을 혼용하면 거부한다. |
| 경로 추천 | 실제 검색과 회원 재탐색은 AWS 개인화 점수 v3를 사용한다. 기존 `compare()` 기본 호출 및 MOCK/REPLAY의 의미를 유지한다. |
| ITS | 기본 OFF. 켠 경우 노드링크·관측값을 보정에 사용한다. 관측이 만료되거나 사용 불가하면 카카오 기준을 유지한다. ITS 계산 도중 오래된 재탐색 결과도 저장하지 않는다. |
| 성장 접속 경로 | `/mobile-account/api/v1/growth`와 `/account/api/v1/growth`가 회원 서비스로 연결된다. 브라우저 경로는 팀 쿠키도 필요하며, 두 경로 모두 Bearer 인증·회원 서버 확인·캐시 금지를 유지한다. |
| 로그인 | AWS의 접속 코드 폼 `Referrer-Policy: same-origin` 수정과 main의 최신 소셜 로그인/앱 복귀 화면을 함께 유지한다. |
| 실행 구성 | `deploy/launch.py`에서 guest/apk/member/web을 분리한다. 실행 코드는 `deploy/team_web.py`로 관리하고 `private/`에는 설정만 둔다. 웹은 최신 `frontend/dist`를 읽는다. |
| 의존성 | AWS ITS에서 사용하던 `pyproj==3.8.0`, `pyshp==3.1.8`을 pyproject와 lock에 추가했다. 기존 의존성 버전은 유지했다. |

역할별 기본 포트는 guest 8000, APK 8001, member 8011, web 8020이며 모두 loopback 바인딩이다. `guest` 역할 이름은 기존 웹 팀 미리보기 서버를 뜻한다. 설치별 익명 게스트 API는 APK 서비스가 처리한다. APK/web의 게스트 허용은 두 systemd drop-in에서 함께 설정하고, guest/member 런처는 게스트 예산을 0으로 고정한다.

## 로컬 검증

전체 백엔드 결과: **122 passed, 1 warning** (5.97초).

- 백엔드 증거: `.validation/backend-tests.xml`.
- 새 런처·게이트웨이 테스트는 guest/apk/member/web 실제 factory를 사용한다. 임시 설정·DB와 ASGI 전송으로 로그인, 회원/모바일 성장 조회, 계정 분리, 게스트 전체 한도, App Links 전달 Host를 검증했다.
- 실제 로컬 HTTP 요청 49개 통과: `.validation/member-contract.json`. 실제 FastAPI/SQLite와 합성 인증·경로·위치로 검증했다. 검색 +5, LIVE 도착 +20 한 번, 취소/REPLAY 0, 계정 분리, 재탐색 버전과 오래된 요청 거부를 확인했다.
- ITS는 임시 EPSG:5179 노드링크 파일을 만들어 실제 pyproj/pyshp로 읽었다. 합성 최신 관측값 반영과 만료 시 기본 혼잡도로 복귀를 확인했다.
- `pnpm check` 통과: 타입 검사 및 최신 번들 빌드. 일반 QA 빌드 이후 아래 배포 설정으로 다시 빌드했다.
- frontend CI의 10개 QA 통과: `check`, `states`, `welcome`, `frontend-workflow`, `vehicle-motion`, `local-integration`, `native-guidance-ui`, `native-entry`, `trip-history-store`, `screen-back`.
- 인증 QA 4개 통과: `member-auth`, `native-oauth-relay`, `auth-session`, `social-auth`.
- 새 `deployment-entry` QA 통과: 실제 배포 번들의 첫 화면·OAuth 콜백에서 회원 로그인 진입을 확인했다. 인증 공급자와 폰트 응답은 가짜 응답으로 대체했고 외부 요청은 차단했다.
- 단일 Starlette/httpx 테스트 어댑터 deprecation 경고는 기존 의존성에서 나온다. 테스트 실패가 아니며 이번 통합에서 전체 의존성을 변경하지 않았다.

실제 Kakao/Supabase 로그인, 실도로 GPS·TTS, 운영 DB 복제본 복원, Oracle Linux/systemd/ngrok 실행, 실제 ITS 서버와 전체 노드링크 데이터 성능은 이번 로컬 검증 범위에 포함되지 않는다.

## 재현 명령

저장소 루트 PowerShell에서 백엔드를 검증한다.

```powershell
uv sync --project backend --locked --dev --python 3.12
uv run --project backend --dev pytest backend/tests -q --junitxml=.validation/backend-tests.xml
```

프론트엔드 배포 설정은 `deploy/web.env.example`에 있다. `VITE_DRIVEUP_SOCIAL_AUTH=true`가 없으면 기본 빌드에서 브라우저 회원 로그인 진입이 제외되므로 함께 설정해야 한다. 공개 JavaScript 지도 키는 확인된 도메인용 값만 별도 로컬 설정에 넣는다.

```powershell
Set-Location frontend
pnpm install --frozen-lockfile
$env:VITE_DRIVEUP_API_MODE = 'http'
$env:VITE_DRIVEUP_API_BASE_URL = '/'
$env:VITE_DRIVEUP_SOCIAL_AUTH = 'true'
pnpm check
pnpm exec vite preview --host 127.0.0.1 --port 18574 --strictPort
```

별도 터미널에서 `frontend`를 작업 폴더로 정해 다음을 실행한다.

```powershell
$env:DRIVEUP_UI_URL = 'http://127.0.0.1:18574'
node qa/deployment-entry.cjs
```

HTTP 계약 검증은 저장소 루트의 별도 터미널에서 아래 fixture를 실행한 다음 수행한다. fixture는 실제 `.env`를 읽지 않고 외부 네트워크를 차단하며 임시 DB만 사용한다.

```powershell
backend/.venv/Scripts/python.exe scripts/run_member_ui_fixture.py --backend-root . --port 18332
# 다른 터미널
backend/.venv/Scripts/python.exe scripts/check_member_live_contract.py --url http://127.0.0.1:18332 --report .validation/member-contract.json
```

## Oracle 배포 준비에 남은 입력

현재 폴더는 로컬 통합·검증 결과이며 운영 이전은 실행하지 않았다. 다음 배포 작업에서는 아래 입력을 한 번에 준비한다.

| 입력 | 용도 |
|---|---|
| `private/runtime.env` | `deploy/runtime.env.example`의 Kakao REST, Supabase URL/공개 키. 실제 값은 저장소에 넣지 않는다. |
| `private/team-codes.json` | demo1/demo2/demo3에 서로 다른 24자 이상 ASCII 팀 코드. 기존 설정을 안전한 경로로 전달한다. |
| `private/team-fixed-url.txt` | 사용할 고정 HTTPS origin. Supabase/Kakao/Google 콜백 및 앱 연결 주소와 일치해야 한다. |
| `private/android-assetlinks.json` | 실제 Android 패키지와 서명에 맞는 App Links association. 없으면 런처가 모바일 회원 경로를 활성화하지 않는다. |
| `/etc/driveup/ngrok.yml` | 터널 인증. `deploy/ngrok.yml.example`은 값 없는 템플릿이다. |
| `/etc/driveup/its.env` 및 노드링크 | ITS를 켤 때 필요한 키와 데이터. 기본은 OFF이며 기존 drop-in은 env 파일이 존재해야 한다. |
| 기존 SQLite 일관된 백업 | guest/apk/member DB와 APK 게스트 예산 DB. 운영 실행 중 DB 파일 하나만 복사하지 말고 일관된 백업과 복원 증거를 준비한다. |
| Oracle 호스트/권한 | Python 3.12, `driveup` 사용자, `/opt/driveup`, `/var/lib/driveup`, ngrok 설치 및 해당 사용자의 읽기/쓰기 권한. |

`deploy/systemd/`의 유닛과 drop-in은 검토용 파일이다. 아직 설치하거나 enable/start하지 않았다. `ProtectHome=true`이므로 가상환경이 `/root` 또는 개인 홈 아래 Python을 가리키지 않는지 Oracle에서 확인해야 한다. 전체 파일은 `/opt/driveup` 배치를 가정한다.

다음 순서는 Oracle의 분리된 상태 DB에서 실행 확인 → 실제 로그인·검색·성장·앱 복귀 시험 → 일관된 운영 DB 이전과 쓰기 전환 → 공개 주소 전환이다. 이 단계에는 운영 변경이 포함되므로 별도 배포 작업으로 진행한다.

## Oracle 배포 착수 상태

2026-11-18 사용자가 AWS를 유지한 Oracle 배포를 요청했다. 접속 정보 조사 후 사용자는 아직 Oracle 서버를 여는 방법부터 안내가 필요하다고 밝혔다. Oracle VM 생성 및 계정 로그인부터 진행해야 하며, 원격 배포는 아직 실행하지 않았다. 현재 PC의 SSH 설정과 인계 자료에는 Oracle 접속 대상이 없었다.

- 배포 묶음: `share/DriveUp-Oracle-20261118.tar.gz` (63파일, 6,718,204바이트).
- SHA-256: `b79668ff943578fa24ea245f87d9aee06b09091f8d50be6c197717e6fac044c5`.
- `deploy/package_release.py`가 실제 통합 작업 트리와 최신 웹 빌드를 포함하며, `RELEASE-MANIFEST.sha256` 및 `RELEASE-PROVENANCE.json`을 추가한다. 압축 CRC와 63개 항목의 경로·내용 해시를 다시 검증했다. 운영 비밀값·DB·개발 가상환경은 포함하지 않았다.
- 로컬 `DriveUp_backend_handoff_a8f948a/.env`에 Kakao REST·Supabase URL/공개 키 설정이 있다. 값은 출력하거나 배포 묶음에 넣지 않았다. 형식만 검사했으며 Oracle에서의 실제 유효성은 미확인이다.
- 초기 Oracle 배포는 새 DB, ITS OFF, AWS와 다른 접속 주소를 사용한다. AWS 서비스·주소·DB 및 기존 앱은 유지한다. 운영 데이터 이전·주소 전환은 초기 병행 배포에 포함하지 않는다.
- 브라우저에 Oracle Free Tier 안내 페이지를 열었다. 계정 가입/로그인 후 홈 리전·무료 사용 범위·생성 가능한 VM을 실제 콘솔에서 확인할 예정이다.

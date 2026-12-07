# Android 회원 로그인·주행 안내 로컬 연결

최신 실기기 수정·설치·기록 저장 결과는 [112번 점검 문서](112_member_phone_fixes_20261110.md)를 참조한다. 아래 검증 결과는 11월 9일 당시 기록이다.

2026-11-09 로컬 검증 기록이다. 프론트 회원 연결 `c7b0ba9`을 바탕으로 Android에 연동했다. 회원 기능을 실행하려면 별도 인계 체크아웃 `a8f948a`의 백엔드가 필요하다. 기존 Android 빌드에서 회원 로그인이 꺼져 있으면 일반 시작 화면으로 진입한다.

## 연결 범위

- 기존 인계본의 Android OAuth, GPS·한국어 TTS, 위치 권한, 화면 꺼짐 안내 서비스와 지도 구현을 현재 화면에 통합했다. 새 서버나 인증·추천·성장 정책을 추가하지 않았다.
- Android 로그인은 외부 브라우저의 PKCE 흐름을 사용한다. 검증된 Bearer 토큰과 verifier는 네이티브 메모리에만 두며 WebView·기기 설정에 저장하지 않는다. 실제 회원 API 확인 후 홈을 연다.
- 선택 경로를 `/api/v1/navigation/sessions`의 LIVE 세션으로 만들고 전체 안내를 받는다. 실제 위치·지도 준비와 서버 matched 확인을 같은 안내 버전에 연결한다. 브라우저 가상 주행은 기존 REPLAY 흐름을 유지한다.
- 이탈 재탐색은 같은 회원 세션을 사용한다. 저장된 개별 경로 버전과 재탐색으로 증가하는 안내 버전을 구분하며, 응답 유실·재시도와 오래된 응답을 처리한다.
- 도착 추정 후에도 안내 화면을 유지한다. 명시적 안내 종료 때 위치·음성·서비스 정리를 확인하고 회원 종료 결과를 표시한다. 도착 위치가 오래됐으면 새 위치 증거를 확인하며, 실패를 완료로 표시하지 않는다.
- 회원 기록 목록·상세, 미종료 안내 조회·명시적 재개/중단, 계정 변경·만료 시 이전 요청과 안내 정리를 연결했다. 앱 재실행만으로 위치·음성을 자동 재개하지 않는다.
- 결과의 거리·시간은 계획 경로 값이며 실측 주행 통계가 아니다. 성장 상태는 `NOT_CONNECTED`; XP·아바타 정책과 데이터는 양현경 담당 범위로 남긴다.

## 로컬 실행과 APK

이 프론트 폴더의 기존 `backend/` 대신 별도 인계 백엔드를 실행한다. 키는 해당 백엔드의 Git 제외 `.env`, 웹 설정은 `frontend/.env.local`을 사용한다.

```powershell
# 별도 백엔드 체크아웃에서
uv run --project backend python scripts/run_server.py --port 8031

# 이 프론트 통합 체크아웃에서
.\RUN_MEMBER_FRONTEND.ps1 -BackendRoot '백엔드 체크아웃 절대 경로' -NativeOAuthRelay
.\BUILD_MEMBER_ANDROID.ps1 -BackendRoot '백엔드 체크아웃 절대 경로'

# 휴대폰 ADB 연결 후
adb reverse tcp:8031 tcp:8031
adb reverse tcp:5173 tcp:5173
adb install -r share/DriveUp-member-local-20261109.apk
```

`android/local.properties`의 `sdk.dir`에 설치된 Android SDK를 지정한다. 빌드 도우미는 JDK17·Python의 기존 설치를 찾으며 `-JdkRoot`, `-Python`으로 지정할 수도 있다. `driveup.buildDir`의 상대 경로는 `android/app` 기준이다. Gradle이 실제 빌드 경로의 APK를 `share/`에 복사한다. 기본 빌드는 웹 자산·폰트 포함, Android 단위 검사·APK·lint를 실행한다.

회원 빌드는 웹 자산을 다시 생성하고 저장 경로 시연용 자산과 재생 모드를 제외한다.

실기기 기존 앱과 서명이 다르면 `install -r`이 실패할 수 있다. 위 명령은 기존 앱을 자동 삭제하지 않는다.

## 로컬 로그인 복귀

로컬 debug 빌드는 고정 loopback 주소 `http://127.0.0.1:8031`의 회원 서버와 `http://127.0.0.1:5173`의 로그인 보조 페이지를 사용한다. `adb reverse`로 연결하므로 두 서버와 ADB 연결이 유지되어야 한다.

외부 브라우저는 `/auth/native-start`를 거쳐 기존 `/auth/callback`으로 돌아온다. ‘DriveUp으로 돌아가기’를 누르면 짧은 인증 코드만 `driveup-local://auth/callback`으로 전달하고 앱이 PKCE 교환·회원 검증을 마친다. 서버용 REST 키는 APK에 넣지 않는다. 원격 Supabase 설정이나 OAuth 제공자 설정은 이 작업에서 바꾸지 않는다.

이 보조 페이지는 명시적 실행 옵션·loopback 접속·고정 Host·Origin·허용된 Supabase 주소와 PKCE 매개변수를 검사한다. 일반 웹 로그인과 앱 로그인은 별도 흐름이다. HTTPS 배포판은 별도의 고정 계정 주소와 검증된 App Link 등록이 필요하다. debug loopback 예외와 custom scheme을 운영 배포 설정으로 사용하지 않는다.

## 검증 경계

최종 소스의 Android 단위·HTTP 통합 검사는 215개 중 207개 통과, 비공개 저장 자료가 필요한 8개 건너뜀, 실패 0이다. 실제 로컬 HTTP 응답을 네이티브 파서·안내 계획·컨트롤러에 넣고 서버 matched 전 음성 차단, matched 후 실행, 재탐색 버전 2 복구와 자동 시작 방지를 확인했다. 위치 센서와 음성 출력은 합성 대역이다.

프론트 타입 검사와 Android용 웹 빌드, `native-member-ui.cjs`, `native-oauth-relay.cjs`, 기존 회원·소셜·이메일 인증 검사와 모바일 안내 레이아웃 검사가 통과했다. 네이티브 화면 검사는 브리지 대역으로 로그인 만료·재로그인, 회원 성향 저장, 명시적 종료와 응답 유실 재시도, 기록 상세를 확인한다. 브라우저 REPLAY 회귀 검사는 별도로 54회 HTTP 요청을 통과했다.

`BUILD_MEMBER_ANDROID.ps1`의 최종 APK 생성·단위 검사·lint가 성공했다. lint 오류 0·경고 36이며 라이브러리 새 버전 안내 등은 이번 연결 작업에서 임의 업그레이드하지 않았다. APK 서명과 ZIP 무결성, 최신 웹 자산 일치, 서버 비밀키 미포함을 확인했다. 결과와 APK는 Git 제외 `reports/android-member-20261109/result.json`, `share/DriveUp-member-local-20261109.apk`에 있다. 현재 연결된 휴대폰이 없어 설치·실기기 검증은 실행하지 않았다.

`scripts/check_member_live_contract.py`는 실제 FastAPI·SQLite에 합성 인증·경로·위치로 33회 HTTP 요청을 보내 시작·matched·재탐색·종료·기록·계정 격리를 검사한다. 실제 센서나 실도로 주행 시험은 아니다.

기존 Android 위치·지도·음성 코드의 재사용과 회원 API 연결이 실제 기기에서의 정상 동작을 대신 입증하지 않는다. 물리 기기 로그인 복귀, 지도 키·앱 서명 등록, GPS·한국어 음성 청취, 화면 꺼짐/복귀, 실제 경로 이탈과 도착은 기기 연결 후 별도로 점검한다. 재생·합성 검사에서 실제 주행 보상을 지급하지 않는다.

공식 인증·플랫폼 동작은 [Supabase PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow), [모바일 로그인 복귀](https://supabase.com/docs/guides/auth/native-mobile-deep-linking), [Android 위치 foreground service](https://developer.android.com/develop/background-work/services/fgs/service-types), [Android App Links](https://developer.android.com/training/app-links/add-applinks)를 대조했다.

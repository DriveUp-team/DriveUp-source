# DriveUp 프론트엔드 인계

## 화면 흐름

- 시작 화면에서 게스트로 진입하면 홈에서 출발지·목적지를 검색하고 경로를 비교할 수 있습니다. 즐겨찾는 장소는 기기에 저장합니다. 성향이나 장소를 불러오는 중에 실패하면 해당 화면에서 다시 요청할 수 있습니다.
- Android의 저장 경로 재생에서는 진행 방향에 맞춰 카카오 지도가 회전하고 오리가 앞을 향합니다. 재생이 끝나면 안내 화면에서 `안내 종료`를 눌러 계획 거리·시간과 보상 결과를 확인합니다. 가상 이동의 획득 경험치는 0입니다.
- `기록 → 주행 기록`에서는 최근 50개 안내의 종료 결과를 다시 엽니다. `내 정보` 상단 프로필을 누르면 아바타 상세 화면으로 이동합니다. `알림 설정`에서는 주행 기록 저장과 레벨업에 관한 앱 내 알림을 조절합니다.

## 실행

Node.js 22 이상과 pnpm 10.34.3을 준비하고 `frontend`에서 다음 명령을 실행합니다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

기본 주소는 `http://127.0.0.1:5173`입니다. 기본 예시 모드에서는 서버 없이 화면 흐름을 확인할 수 있습니다. 브라우저에서 백엔드를 연결하려면 `.env.local`에 `VITE_DRIVEUP_API_MODE=http`, `VITE_DRIVEUP_API_BASE_URL=/`를 설정하고 개발 서버를 다시 시작합니다. 개발 서버는 API 요청을 기본적으로 PC의 `127.0.0.1:8000`으로 전달합니다. 접속 코드와 서버용 키는 서버 또는 Android 연결 설정에서 관리합니다. [브라우저 설정 예시](.env.example)

Android는 JDK 17과 Android SDK 36을 준비하고 저장소 루트의 `BUILD_UI_PREVIEW.ps1`로 웹 화면을 포함한 APK를 빌드합니다. 저장 경로 시연을 포함하려면 `driveup.savedRoutePreview=true`를 설정하고 팀에서 받은 요청·응답 샘플 및 Native App Key를 사용해 `BUILD_ANDROID_HANDOFF.ps1`을 실행합니다. 실기기에서 PC 백엔드를 사용하려면 서버를 실행하고 `adb reverse tcp:8000 tcp:8000`으로 연결한 뒤 앱의 서버 주소를 `http://127.0.0.1:8000`으로 지정합니다. [Android 설정 예시](../android/local.properties.example)

## 검증

`frontend`에서 `pnpm check`로 타입 검사와 배포용 번들 빌드를 실행합니다. 개발 서버를 띄운 상태에서 `node qa/check.cjs`와 `node qa/screen-back.cjs`로 모바일·데스크톱 화면과 뒤로가기를 확인할 수 있습니다. Windows에서는 기본적으로 Edge를 사용하고, Linux에서는 `pnpm exec playwright install --with-deps chromium`으로 테스트 브라우저를 준비합니다. HTTP 모드에서 `VITE_DRIVEUP_REPLAY=true`로 실행한 화면에는 `node qa/retry-lookups.cjs`를 사용합니다. 이 검사는 응답 시간을 제어해 실패 후 재시도와 오래된 응답 처리를 확인합니다.

Galaxy S24에서 로컬 개발 APK로 저장 경로 재생, 명시적 안내 종료, 이전 결과 열기, 시스템 뒤로가기와 알림 설정 저장을 확인했습니다. PC의 데모 백엔드에 연결한 뒤 같은 오류 화면에서 다시 시도해 성향 네 항목이 서버 응답과 일치하는 것도 확인했습니다. [실기기 검증 스크립트](qa/android-back-retry.cjs)

팀 서버의 사용자 인증, Android 소셜 로그인, 실도로 GPS에 따른 음성 안내·이탈 재탐색·도착 및 백그라운드 안내는 후속 통합 대상입니다. 주행 결과와 아바타 화면에는 향후 확정되는 경험치 계산 방식과 레벨별 아바타 디자인을 반영합니다.

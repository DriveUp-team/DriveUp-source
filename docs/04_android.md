# Android 앱 열기

## 현재 준비된 범위
Kotlin과 Jetpack Compose로 만든 시작 코드입니다. 경로 비교, 성향 설정, 성장 화면과 로컬 서버 통신이 들어 있습니다. **실제 지도, 실제 장소 선택 화면, 아바타 이미지, 로그인은 아직 없습니다.** 제작 환경에서 Android SDK 다운로드와 빌드를 실행하지 못했습니다. 앱이 설치되는지는 아래 단계에서 확인합니다.

## 1. Android Studio와 SDK 준비
https://developer.android.com/studio 에서 본인 OS에 맞는 Android Studio를 설치합니다. 설치 안내에서 Android SDK도 설치합니다.
SDK Manager에서 **Android API 36**과 SDK Platform-Tools를 준비합니다. 프로젝트는 AGP 8.13.0, Kotlin 2.2.20, Gradle 8.13, JDK 17을 선택했습니다. 최신 버전이라는 뜻이 아니라 이 시작 코드의 선택입니다.

Gradle JDK는 Settings의 Build Tools / Gradle에서 JDK 17을 지정합니다. Download JDK 기능으로 설치할 수 있습니다. 프로젝트를 열 때 임의로 모든 버전을 업그레이드하지 않습니다.

## 2. 공식 Gradle wrapper 파일 준비
`driveup` 폴더에서 다음 명령을 실행합니다.

```bash
uv run --no-project --python 3.12 scripts/bootstrap_android.py
```

공식 Gradle 저장소에서 빌드 실행 파일을 받고 JAR 및 배포 파일의 SHA-256 값을 확인하도록 구성했습니다. 기존 파일은 덮어쓰지 않습니다. 인터넷이 필요합니다. 실패 시 임의 사이트에서 JAR를 받지 말고 오류를 공유합니다.

## 3. 프로젝트 열기
Android Studio → Open → **driveup 안의 android 폴더**를 선택합니다. 전체 driveup이 아니라 `settings.gradle.kts`가 있는 android입니다. Gradle Sync가 끝날 때까지 기다립니다.

## 4. 에뮬레이터 실행
Device Manager에서 휴대폰 가상 기기 하나를 만들고 API 36 이미지를 받습니다. 드롭다운에서 해당 기기를 고른 뒤 Run 버튼을 누릅니다. 다른 터미널에는 시작 서버를 켜 둡니다.

에뮬레이터의 기본 서버 주소는 `http://10.0.2.2:8000`입니다. 이는 가상 휴대폰에서 개발 PC에 접속할 때 쓰는 주소입니다. PC 브라우저에서는 `http://127.0.0.1:8000`을 사용합니다.

## 5. 실제 휴대폰을 USB로 연결하는 경우
휴대폰의 개발자 옵션과 USB 디버깅을 켜고, 본인 PC 연결을 승인합니다. Platform-Tools의 adb가 실행되는 터미널에서 다음을 실행합니다.

```bash
adb devices
adb reverse tcp:8000 tcp:8000
```

Android Studio가 만든 `android/local.properties`의 **기존 sdk.dir 줄은 지우지 않고** 아래 한 줄을 추가합니다.

```properties
driveup.apiUrl=http://127.0.0.1:8000
```

Sync 후 앱을 다시 실행합니다. USB 연결과 PC 서버를 유지합니다. 학교 Wi-Fi에 서버 포트를 열거나 방화벽을 끄지 않아도 됩니다. adb를 못 찾으면 Android Studio의 SDK 위치에서 platform-tools 폴더를 확인합니다.

## 6. 완료 확인
예시 비교 버튼으로 MOCK 결과가 나타나는지, 성향을 바꾸고 저장한 값이 다시 표시되는지 확인합니다. Android 실행 화면을 남깁니다. 지도 안내문이 보이는 것은 **지도 인증 완료가 아닙니다.** 다음 작업으로 실제 Kakao MapView를 넣고 인증해야 합니다.

## 꼭 구분
현재 코드는 debug 연습용입니다. release는 HTTP 통신과 연습 API를 허용하지 않도록 막았습니다. HTTPS와 실제 인증을 구현하기 전 공개 배포하지 않습니다. API 26 미만의 기기는 이 시작 코드의 지원 대상이 아닙니다.

공식 확인 자료:
- https://developer.android.com/build/releases/agp-8-13-0-release-notes
- https://developer.android.com/develop/ui/compose/bom/bom-mapping
- https://developer.android.com/studio/run/emulator-networking

## 내비게이션 추가 준비
기존 시작 코드를 보존하고 별도 실험 브랜치에서 인앱 내비게이션 SDK 샘플부터 시험합니다. SDK 네이티브 키·서명 키해시·minSdk/Gradle/ABI 호환성은 공식 시작 문서로 확인합니다. 지도 SDK, 인앱 길찾기 SDK, 앱투앱 SDK는 서로 다른 기능입니다.
선택 경로 유지가 확인된 방식 하나를 2주차에 정합니다. 직접 위치 처리는 앱이 보이는 상태에서 위치 권한을 받은 뒤 location Foreground Service를 시작하는 안입니다. Android14+의 서비스 유형/권한, 알림, Android12+의 정밀/대략 위치 선택을 실제 targetSDK 기준으로 점검합니다. 종료 후 위치 수신과 음성을 중단하고 앱 강제종료 후 무조건 자동 재개하지 않습니다.
직접 음성안내를 만드는 경우 TextToSpeech의 한국어 지원·초기화·mute·종료·큐 중복을 시험합니다. 지도선과 안내 데이터가 같은 route_version인지 확인합니다. 문서 추가가 AndroidManifest나 앱 코드에 기능을 구현한 것은 아닙니다. 세부사항은 docs/13_navigation_plan.md를 따릅니다.
공식 자료: https://developers.kakaomobility.com/guide/android-ui/start.html
https://developer.android.com/develop/background-work/services/fgs/service-types
https://developer.android.com/develop/sensors-and-location/location/permissions
https://developer.android.com/reference/android/speech/tts/TextToSpeech

# Windows 개발환경 설치

## 1. 폴더 준비
ZIP을 우클릭해 모두 압축 해제합니다. 처음에는 `C:\projects\driveup`처럼 짧은 경로를 권합니다. 학교 공용 PC라면 설치 권한을 먼저 확인하고, 권한 제한을 우회하지 않습니다.

탐색기에서 `driveup` 폴더를 연 뒤 주소창에 `powershell`을 입력하고 Enter를 누릅니다. `dir`을 입력했을 때 `README.md`, `backend`, `android`가 보이면 위치가 맞습니다.

## 2. uv 설치
PowerShell에서 다음 명령을 실행합니다. uv는 Python과 필요한 패키지를 관리하는 도구입니다.

```powershell
winget install --id=astral-sh.uv -e
```

설치가 끝나면 PowerShell을 닫았다가 새로 열고 확인합니다.

```powershell
uv --version
```

winget이 없거나 차단되어 있다면 공식 설치 문서를 보고 허용된 방식으로 설치합니다: https://docs.astral.sh/uv/getting-started/installation/
회사나 학교의 보안 설정을 끄거나 실행 정책을 컴퓨터 전체에 대해 바꾸지 않습니다.

## 3. 서버 켜기
탐색기에서 `START_BACKEND.cmd`를 두 번 클릭합니다. 처음 실행은 Python 3.12와 패키지를 내려받으므로 인터넷이 필요합니다. 다운로드 오류가 보이면 창을 캡처합니다.

브라우저 주소창에 `http://127.0.0.1:8000`을 입력합니다. `docs/00_first_success.md`를 따라 연습합니다. 종료는 서버 창에서 Ctrl+C입니다.

## 4. Git과 GitHub CLI는 팀 코드 공유 때 설치
아직 서버 연습 중이면 나중에 설치해도 됩니다. 팀장은 저장소를 만들 때 필요합니다.

```powershell
winget install --id Git.Git -e
winget install --id GitHub.cli -e
```

터미널을 새로 열고 `git --version`, `gh --version`을 확인합니다. 다음은 `docs/03_github.md`입니다.

## 5. Android 앱 도구
Android Studio는 공식 배포본을 설치합니다: https://developer.android.com/studio
설치 후 `docs/04_android.md`를 따릅니다. Python 서버 설치와 Android 설치는 서로 다른 단계입니다.

## 확인
서버 첫 화면이 열리지 않으면 설치를 무작정 반복하지 않습니다. 실행한 명령, 현재 폴더, 마지막 오류 문장을 `templates/help_request.md`에 적어 공유합니다.

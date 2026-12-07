# macOS / Linux 개발환경 설치

## 1. uv 설치
공식 문서를 확인한 뒤 허용된 개인 개발환경에서 설치합니다.
https://docs.astral.sh/uv/getting-started/installation/

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

설치 안내에 따라 터미널을 다시 열고 `uv --version`을 확인합니다. 학교 공용 서버에 관리자 권한으로 설치하거나 공통 Python을 교체하지 않습니다.

## 2. 폴더 열기와 서버 실행
ZIP을 모두 압축 해제합니다. 터미널에서 풀린 driveup 폴더로 이동합니다. 아래 경로는 본인이 압축을 푼 위치로 바꿉니다.

```bash
cd ~/Downloads/driveup
ls
bash START_BACKEND.sh
```

`README.md`와 backend 폴더가 보이는 위치에서 실행해야 합니다. 브라우저에서 `http://127.0.0.1:8000`을 엽니다. 서버 종료는 Ctrl+C입니다.

## 3. 테스트
다른 터미널에서 같은 폴더로 이동한 후 다음 명령을 실행합니다.

```bash
bash RUN_TESTS.sh
```

## 4. Android와 GitHub
Android Studio는 공식 배포본을 사용합니다. Linux 원격 서버만으로 휴대폰 화면을 확인했다고 처리하지 않습니다. GUI와 실제 기기 또는 에뮬레이터가 필요합니다.
Git은 OS에 맞는 공식 설치 방법, GitHub CLI는 https://cli.github.com 의 안내를 사용합니다. 설치 후 `docs/03_github.md`와 `docs/04_android.md`로 넘어갑니다.

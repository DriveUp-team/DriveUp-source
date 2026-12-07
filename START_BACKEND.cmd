@echo off
chcp 65001 >nul
cd /d "%~dp0"
where uv >nul 2>nul
if errorlevel 1 (
  echo uv가 없습니다. docs\01_setup_windows.md를 먼저 읽어주세요.
  pause
  exit /b 1
)
if exist backend\uv.lock (uv sync --project backend --locked) else (uv sync --project backend)
if errorlevel 1 (pause & exit /b 1)
echo 브라우저 주소창에 http://127.0.0.1:8000 을 입력하세요.
echo 서버 종료는 Ctrl+C입니다. 이 창을 닫으면 서버가 꺼집니다.
uv run --project backend python scripts/run_server.py
pause

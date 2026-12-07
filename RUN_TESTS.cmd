@echo off
cd /d "%~dp0"
uv run --project backend pytest backend/tests -q
pause

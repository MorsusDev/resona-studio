@echo off
setlocal
title Resona Studio — Piano Workstation
echo Starting Resona Studio on http://127.0.0.1:8742 ...

set "STUDIO_ROOT=%~dp0"
set "PY_EXE=python"

if exist "%STUDIO_ROOT%backend\.venv\Scripts\python.exe" (
  set "PY_EXE=%STUDIO_ROOT%backend\.venv\Scripts\python.exe"
) else if exist "%STUDIO_ROOT%.venv\Scripts\python.exe" (
  set "PY_EXE=%STUDIO_ROOT%.venv\Scripts\python.exe"
) else if exist "%STUDIO_ROOT%..\resona-amt\.venv\Scripts\python.exe" (
  set "PY_EXE=%STUDIO_ROOT%..\resona-amt\.venv\Scripts\python.exe"
)

cd /d "%STUDIO_ROOT%backend"
set "PYTHONPATH=."
start "" /b "%PY_EXE%" -m uvicorn app.main:app --host 127.0.0.1 --port 8742
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8742"
echo Resona Studio is running! Close this window to stop the local server.
pause >nul

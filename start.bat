@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Harden state/ ACLs (Windows needs WRITE_DAC; the directory owner normally has it,
rem so no UAC prompt in the usual case). This NEVER blocks startup: if it cannot get
rem permission it prints a copy-pasteable command and exits 0.
rem See docs/guides/SECURITY_BASELINE.md ("secrets at rest").
call "%~dp0node.cmd" scripts\harden-state-acl.mjs --quiet
:loop
rem The DSH desktop app picks a new local port on every launch; align
rem config.json (dsh.baseUrl) before starting the bridge. Failure is
rem non-blocking: the script exits 1 and the bridge just retries.
call "%~dp0node.cmd" scripts\sync-dsh-url.mjs --quiet
call "%~dp0node.cmd" src\bridge.js
set code=%errorlevel%
if "%code%"=="2" (
    echo [%date% %time%] bridge already running in another window. Exiting.
    pause
    exit /b 2
)
echo [%date% %time%] bridge exited (code %code%), restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop

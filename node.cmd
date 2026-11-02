@echo off
rem Node launcher shim for qq-bridge (this machine has no node on PATH).
rem cmd resolves the current directory first, and start.bat does "cd /d %~dp0",
rem so placing this shim in the repo root makes bare "node" work.
rem Lookup order: system install -> SnowLuma bundled node.exe -> DSH runtime node.
rem Fails loudly instead of silently doing nothing. Keep this file ASCII-only:
rem cmd.exe reads .cmd in the OEM code page, so UTF-8 CJK comments break parsing.
setlocal
set "NODE="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE for /d %%D in ("C:\SnowLuma-*") do if exist "%%~fD\node.exe" set "NODE=%%~fD\node.exe"
if not defined NODE if exist "D:\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "NODE=D:\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if not defined NODE (
  echo [node.cmd] No usable node.exe found. Install Node.js 22.13+ or edit the lookup order in this file.
  exit /b 1
)
"%NODE%" %*
exit /b %errorlevel%

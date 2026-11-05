@echo off
rem Real-time song-library sync: publish newly trained songs and scp them to the
rem online bridge. Startup settings live in config.json (socialV2.voice.sync).
rem Keep this file ASCII-only: cmd.exe reads .cmd in the OEM code page.
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0node.cmd" scripts\sync-song-library.mjs %*
set code=%errorlevel%
if not "%code%"=="0" pause
exit /b %code%

@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem ffmpeg / ffprobe：图片压缩、GIF 抽帧、音频时长探测都靠它们。
rem 没装时桥接只会降级（大图压不动、动图只给首帧），所以在这里兜底设一次；
rem 换路径时改这两行，或删掉改用系统 PATH / config.json 的 socialV2.voice.ffmpegPath。
set "FFMPEG_PATH=C:\Users\Administrator\ffmpeg\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe"
set "FFPROBE_PATH=C:\Users\Administrator\ffmpeg\node_modules\@ffprobe-installer\win32-x64\ffprobe.exe"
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
    echo [%date% %time%] bridge already running in another window, retry in 60 seconds...
    ping -n 61 127.0.0.1 >nul
    goto loop
)
echo [%date% %time%] bridge exited (code %code%), restarting in 5 seconds...
ping -n 6 127.0.0.1 >nul
goto loop

@echo off
cd /d C:\qq-bridge
set "FFMPEG_PATH=C:\Tools\ffmpeg\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe"
set "FFPROBE_PATH=C:\Tools\ffmpeg\node_modules\@ffprobe-installer\win32-x64\ffprobe.exe"
echo [%date% %time%] bat start, cwd=%cd% >> C:\deploy\bat-trace.log
"C:\Program Files\nodejs\node.exe" src\bridge.js >> C:\deploy\bat-trace.log 2>&1
echo [%date% %time%] node exited code=%errorlevel% >> C:\deploy\bat-trace.log

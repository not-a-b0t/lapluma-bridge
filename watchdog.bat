@echo off
cd /d C:\qq-bridge
:loop
"C:\Program Files\nodejs\node.exe" "C:\qq-bridge\watchdog.mjs" >> "C:\qq-bridge\state\watchdog.err.log" 2>&1
timeout /t 60 /nobreak >nul
goto loop

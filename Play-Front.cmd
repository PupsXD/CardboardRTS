@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
node scripts/play-front.mjs %*
if not errorlevel 1 exit /b 0
pause
exit /b 1

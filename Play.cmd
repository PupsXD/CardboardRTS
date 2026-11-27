@echo off
rem Одиночная игра: сборка клиента и открытие браузера на 127.0.0.1:5173.
rem Сервер комнат не запускается. Для сети — Play-Online.cmd.
chcp 65001 >nul
setlocal
if not exist "%~dp0scripts\play.mjs" (
  echo Не найден scripts\play.mjs рядом с этим файлом. Запускайте файл из папки проекта.
  pause
  exit /b 2
)
node "%~dp0scripts\play.mjs" %*
set "PLAY_EXIT=%ERRORLEVEL%"
if not "%PLAY_EXIT%"=="0" pause
exit /b %PLAY_EXIT%

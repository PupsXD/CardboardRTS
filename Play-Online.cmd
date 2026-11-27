@echo off
rem Сетевая игра: тот же клиент плюс сервер комнат на 127.0.0.1:4281, за один запуск.
rem Ctrl+C останавливает только процессы, запущенные этим окном.
chcp 65001 >nul
setlocal
if not exist "%~dp0scripts\play.mjs" (
  echo Не найден scripts\play.mjs рядом с этим файлом. Запускайте файл из папки проекта.
  pause
  exit /b 2
)
node "%~dp0scripts\play.mjs" --online %*
set "PLAY_EXIT=%ERRORLEVEL%"
if not "%PLAY_EXIT%"=="0" pause
exit /b %PLAY_EXIT%

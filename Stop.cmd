@echo off
rem Остановка запущенного клиента и сервера комнат CardboardRTS (порты 5173 и 4281).
rem Чужие программы не трогает: проверяет, что процесс относится именно к этой папке проекта.
chcp 65001 >nul
setlocal
if not exist "%~dp0scripts\play.mjs" (
  echo Не найден scripts\play.mjs рядом с этим файлом. Запускайте файл из папки проекта.
  pause
  exit /b 2
)
node "%~dp0scripts\play.mjs" --stop %*
set "STOP_EXIT=%ERRORLEVEL%"
if not "%STOP_EXIT%"=="0" (
  pause
  exit /b %STOP_EXIT%
)
if "%~1"=="" ping -n 3 127.0.0.1 >nul
exit /b 0

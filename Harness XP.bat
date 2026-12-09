@echo off
rem Harness XP: starts the desktop. The first time, it runs setup, which downloads what the desktop is built from.
setlocal
set "XP=%~dp0xp"
set ELECTRON_RUN_AS_NODE=
if not exist "%XP%\node_modules\electron\dist\electron.exe" goto :setup
if not exist "%XP%\desktop\build\index.html" goto :setup
goto :start

:setup
where node >nul 2>nul
if errorlevel 1 (
  echo Harness XP needs Node.js and Git on this PC. Install them, then run this again.
  pause
  exit /b 1
)
echo Setting up Harness XP for the first time. This downloads the desktop's source and its packages,
echo and takes a few minutes.
node "%XP%\tools\setup.js"
if errorlevel 1 goto :failed

:start
start "" "%XP%\node_modules\electron\dist\electron.exe" "%XP%"
exit /b 0

:failed
echo.
echo Harness XP could not be set up. The lines above say why.
pause
exit /b 1

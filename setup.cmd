@echo off
rem Sets this copy up: Electron, the desktop's source and packages, the build, and Clippy's pictures.
rem This is the only step that downloads anything. Run it again any time; it only does what is missing.
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Setup needs Node.js and Git on this PC. Install them, then run this again.
  pause
  exit /b 1
)
node "%~dp0xp\tools\setup.js"
if errorlevel 1 (
  echo.
  echo Setup did not finish. The lines above say why.
  pause
  exit /b 1
)
pause

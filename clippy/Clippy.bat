@echo off
rem Clippy on the desktop: starts with the Electron of the xp folder next to this one and leaves no console open.
rem A second start just shows him again. Arguments go along: "Clippy.bat --hidden" starts him put away (tray only).
setlocal
set "CLIPPY=%~dp0"
set "ELECTRON=%CLIPPY%..\xp\node_modules\electron\dist\electron.exe"
rem VS Code terminals set this, and it would make Electron run as plain Node.
set ELECTRON_RUN_AS_NODE=
if not exist "%ELECTRON%" (
  echo Clippy runs on the Electron of the xp folder next to this one, and it is not installed yet.
  echo In that folder ^(..\xp^) run: npm install
  echo Then in this folder run: node tools\setup.js
  pause
  exit /b 1
)
if not exist "%CLIPPY%ui\vendor\clippyjs\agents\clippy\map.mjs" goto setup
if not exist "%CLIPPY%assets\clippy.ico" goto setup
start "" "%ELECTRON%" "%CLIPPY%." %*
exit /b 0

:setup
echo Clippy's artwork is not on this PC yet. Setup fetches it once, from the clippyjs npm package.
echo In this folder run: node tools\setup.js
pause
exit /b 1

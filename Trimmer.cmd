@echo off
rem Double-click to start, or drop a video file onto this icon.
set "ELECTRON=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON%" (
  echo Run "npm install" and then "npm start" once first.
  pause
  exit /b 1
)
start "" "%ELECTRON%" "%~dp0." %*

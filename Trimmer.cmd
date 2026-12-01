@echo off
rem Double-click to start, or drop a video file onto this icon.
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." %*

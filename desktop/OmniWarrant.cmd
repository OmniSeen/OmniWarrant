@echo off
rem Starts the OmniWarrant desktop app: double-click this file. Its console closes as soon as the app is on its way.
rem After a first start, the shortcut OmniWarrant.lnk beside this file starts the app with no console at all.
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0node_modules\electron\dist\electron.exe" goto missing
if exist "%~dp0OmniWarrant.lnk" goto shortcut
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
exit /b 0

:shortcut
start "" "%~dp0OmniWarrant.lnk"
exit /b 0

:missing
echo The desktop app is not installed yet. In the OmniWarrant folder, run:  bun run desktop:setup
pause
exit /b 1

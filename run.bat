@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Panel Maker Studio
pushd "%~dp0" || goto :folderError
set "OPEN_BROWSER=--open"
if /i "%~1"=="--no-browser" set "OPEN_BROWSER="

rem The portable ZIP includes a matching runtime, app build and SQLite module.
if exist "runtime\node.exe" (
  if not exist "dist\index.cjs" goto :filesMissing
  set "NODE_ENV=production"
  set "START_STUDIO=runtime\node.exe dist\index.cjs"
  goto :launch
)

if not exist "package-lock.json" goto :filesMissing
if not exist "server\index.ts" goto :filesMissing
if not exist "script\check-install.cjs" goto :filesMissing

where node.exe >nul 2>&1 || goto :needNode

set "NODE_ENV=development"
set "START_STUDIO=node.exe --import tsx server\index.ts"
node.exe script\check-install.cjs
if errorlevel 2 goto :needNode
if not errorlevel 1 goto :launch

where npm.cmd >nul 2>&1 || goto :needNode
echo Installing Panel Maker Studio dependencies. This may take a few minutes...
call npm.cmd ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
if errorlevel 1 goto :installError
node.exe script\check-install.cjs
if errorlevel 1 goto :installError

:launch
echo Starting Panel Maker Studio. Keep this window open and press Ctrl+C to stop.
%START_STUDIO% %OPEN_BROWSER%
if errorlevel 1 goto :failed
popd
exit /b 0

:needNode
echo This source copy needs Node.js 22.14+, 24 or 26 with npm.
echo Install a current LTS version from https://nodejs.org/ and reopen run.bat.
goto :portable

:installError
echo Studio could not install or load its dependencies. See the error above.

:portable
echo On Windows x64 you can also download panel-maker-studio-windows-x64.zip
echo from https://github.com/JustLateNightAI/Panel-Maker-Studio/releases/latest
echo Extract it to a new folder and run run.bat. No Node.js or build tools needed.
goto :failed

:filesMissing
echo Extract the entire Panel Maker Studio ZIP before running run.bat.

:failed
popd
pause
exit /b 1

:folderError
echo Could not open the Panel Maker Studio folder. Extract the ZIP to a writable folder.
pause
exit /b 1

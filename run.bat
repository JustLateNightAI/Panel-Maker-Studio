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

where node.exe >nul 2>&1 || goto :needNode
node.exe -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit((major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22 ? 0 : 1)" || goto :needNode

set "NODE_ENV=development"
set "START_STUDIO=node.exe --import tsx server\index.ts"
if not exist "node_modules\.package-lock.json" goto :install
rem A copied installation or a Node.js upgrade can leave the wrong SQLite binary.
node.exe -e "require.resolve('tsx'); require.resolve('vite'); require('better-sqlite3')(':memory:').close()" >nul 2>&1
if not errorlevel 1 goto :launch

:install
where npm.cmd >nul 2>&1 || goto :needNode
echo Installing Panel Maker Studio dependencies. This may take a few minutes...
call npm.cmd ci --include=dev --include=optional --no-audit --no-fund
if errorlevel 1 goto :installError

:launch
echo Starting Panel Maker Studio. Keep this window open and press Ctrl+C to stop.
%START_STUDIO% %OPEN_BROWSER%
if errorlevel 1 goto :failed
popd
exit /b 0

:needNode
echo Install Node.js 22.x ^(22.12 or newer^) with npm from
echo https://nodejs.org/download/release/latest-v22.x/
echo Then close this window and run run.bat again.
goto :failed

:installError
echo Installation failed. Check your internet connection and Node.js version.
echo Use Node.js 22.x ^(22.12 or newer^) with npm, then try again.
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

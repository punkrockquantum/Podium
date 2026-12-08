@echo off
rem Podium 2027 launcher for Windows: double-click this file in the unzipped Podium folder.
rem It finds Node.js, checks its version, starts the game on this computer and opens the
rem browser. If the game is already running it only opens the browser. Nothing is installed
rem and nothing outside this folder is changed. The Mac launcher is start.command.
setlocal
title Podium 2027

rem Work from the folder this file is in, wherever that is (spaces in the path are fine).
pushd "%~dp0" 2>nul
if errorlevel 1 goto nofolder
if not exist "server.mjs" goto notunzipped

if not defined PORT set "PORT=8080"
set "URL=http://localhost:%PORT%/"
set "HEALTH=http://127.0.0.1:%PORT%/api/health"

rem Find Node.js: on the PATH, or where its installer puts it.
set "NODE=node"
"%NODE%" -e "process.exit(0)" >nul 2>nul
if errorlevel 1 set "NODE="
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE goto nonode

rem Podium needs Node.js 18 or newer.
"%NODE%" -e "process.exit(Math.floor(parseInt(process.versions.node, 10) / 18) ? 0 : 1)"
if errorlevel 1 goto oldnode

rem Already running (another window)? Then only open the browser.
"%NODE%" -e "fetch(process.argv[1], { signal: AbortSignal.timeout(1500) }).then(function (r) { return r.json() }).then(function (b) { process.exit(b.app === 'podium' ? 0 : 1) }).catch(function () { process.exit(1) })" "%HEALTH%"
if not errorlevel 1 goto running

rem An office network that inspects HTTPS re-signs certificates: let Node trust the ones
rem this computer trusts. PODIUM_OPEN asks the game to open the browser once it is ready.
set "NODE_USE_SYSTEM_CA=1"
set "PODIUM_OPEN=1"
echo.
echo Starting Podium. The game opens in your browser in a moment.
echo Leave this window open while you play. To stop the game, close this window.
echo.
"%NODE%" server.mjs
if errorlevel 1 goto failed
goto done

:running
echo Podium is already running on this computer. Opening it: %URL%
start "" "%URL%"
goto done

:nofolder
echo Podium could not open its own folder.
echo Move the unzipped Podium folder to your Desktop or Documents and try again.
goto failedpause

:notunzipped
echo This file only works inside the unzipped Podium folder.
echo If you opened it from inside the ZIP: close this window, right-click the ZIP,
echo choose "Extract All", open the new folder and double-click start.bat there.
goto failedpause

:nonode
echo Podium needs Node.js, and it is not installed on this computer.
echo.
echo   1. Open https://nodejs.org in your browser and download the LTS installer.
echo   2. Run the installer and accept the default options.
echo   3. Double-click start.bat again.
goto failedpause

:oldnode
echo Podium needs Node.js 18 or newer, and this computer has an older one.
echo.
echo   1. Open https://nodejs.org in your browser and download the LTS installer.
echo   2. Run the installer and accept the default options.
echo   3. Double-click start.bat again.
goto failedpause

:failed
echo.
echo Podium stopped, or could not start. The lines above say why.
echo If they say the port is used by another program: close that program, or restart
echo this computer, and double-click start.bat again.
goto failedpause

:failedpause
echo.
pause
popd
endlocal
exit /b 1

:done
popd
endlocal
exit /b 0

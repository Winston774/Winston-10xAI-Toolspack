@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto missing
where npm.cmd >nul 2>nul || goto missing
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 goto missing
if exist "node_modules\.bin\vite.cmd" if exist "node_modules\.bin\tsx.cmd" goto start
echo [BananaLive] First run: installing the pinned npm dependencies...
call npm.cmd ci --include=dev --no-audit --no-fund
if errorlevel 1 goto failed
:start
echo [BananaLive] Open http://127.0.0.1:5273/ after the server is ready.
echo [BananaLive] Keep this window open. Press Ctrl+C to stop.
call npm.cmd run dev
if errorlevel 1 goto failed
exit /b 0
:missing
echo [BananaLive] Install Node.js 24 LTS for Windows, then reopen this file.
pause
exit /b 1
:failed
echo [BananaLive] Check the messages above and the learner troubleshooting guide.
pause
exit /b 1

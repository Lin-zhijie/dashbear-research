@echo off
setlocal
pushd "%~dp0" || exit /b 1
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS with npm, then reopen this window.
  echo If Node.js is not installed, run: winget install --id OpenJS.NodeJS.LTS --exact --source winget --no-upgrade
  popd
  pause
  exit /b 1
)
node scripts\setup.mjs --select-plugins %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" (
  echo Setup did not finish. Check the first error above before retrying.
  echo Wait for installation to finish before opening run.cmd.
  pause
  exit /b %result%
)
echo DashBear Kernel Manager installed. Double-click run.cmd to open.

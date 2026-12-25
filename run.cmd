@echo off
setlocal
pushd "%~dp0" || exit /b 1
for %%F in ("node_modules\.bin\electron.cmd" "node_modules\electron\dist\electron.exe" "desktop\renderer-dist\index.html" "dist\server.js") do if not exist "%%~F" goto setup
goto launch

:setup
echo DashBear is not fully installed in this folder.
echo If install.cmd is already running, wait for it to finish.
choice /C YN /M "Run install.cmd now and open DashBear when ready"
if not "%errorlevel%"=="1" goto cancelled
call install.cmd
if errorlevel 1 goto cancelled

:launch
if exist "node_modules\electron\dist\electron.exe" (
  for %%A in ("node_modules\electron\dist\electron.exe") do if %%~zA GTR 65536 (
    start "" "node_modules\electron\dist\electron.exe" . %*
    popd
    exit /b 0
  )
)
call npm.cmd run desktop
set "result=%errorlevel%"
popd
if not "%result%"=="0" (
  echo DashBear could not start. Check the error above.
  pause
)
exit /b %result%

:cancelled
popd
exit /b 1

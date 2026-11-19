@echo off
REM ============================================================
REM  microfeed dev server launcher (hidden background)
REM  Called by dev-local.bat via wscript (no window).
REM  Logs everything to .microfeed\dev-local-start.log
REM ============================================================
setlocal
cd /d "%~dp0"
set "CODEBUDDY_SAFE_DELETE_ENABLED=0"
REM 启用 Pi 执行过程 debug 打印（src/server/debug.ts，DEBUG=1 才打印；生产/默认不设则静默）
set "DEBUG=1"
.\node_modules\.bin\yarn.cmd manage dev --local --instance ctwh-881019-xyz >> .microfeed\dev-local-start.log 2>&1
exit /b 0

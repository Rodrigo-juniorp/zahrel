@echo off
REM Roda os testes do ZAHREL sem depender da ExecutionPolicy.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0test.ps1" %*
pause

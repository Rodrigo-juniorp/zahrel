@echo off
REM Confere o ambiente do ZAHREL sem depender da ExecutionPolicy.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0doctor.ps1" %*
pause

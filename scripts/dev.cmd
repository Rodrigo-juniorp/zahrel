@echo off
REM Abre o ZAHREL em modo desenvolvimento sem depender da ExecutionPolicy.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*

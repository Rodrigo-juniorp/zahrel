@echo off
REM Gera o instalador do ZAHREL sem depender da ExecutionPolicy.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1" %*

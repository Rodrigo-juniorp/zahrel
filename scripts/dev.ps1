# Inicia o ZAHREL em modo desenvolvimento (Tauri + Vite)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

if (-not (Test-Path "node_modules")) {
  Write-Host "instalando dependencias..." -ForegroundColor Cyan
  cmd /c "npm install"
}

cmd /c "npm run app"

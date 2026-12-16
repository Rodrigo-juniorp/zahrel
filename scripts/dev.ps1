# Inicia o ZAHREL em modo desenvolvimento (Tauri + Vite)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "_env.ps1")

Set-Location $ProjectRoot

if (-not (Test-Path "node_modules")) {
  Write-Host "instalando dependencias..." -ForegroundColor Cyan
  cmd /c "npm install"
}

cmd /c "npm run app"

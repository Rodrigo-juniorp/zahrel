# Gera o instalador do ZAHREL (frontend + empacotamento Tauri).
#
# Nao substitua o beforeBuildCommand do tauri.conf.json por um no-op: o
# frontend e embutido no .exe em tempo de compilacao. Se o `dist/` estiver
# vazio nesse momento, o app instala e abre com a tela preta
# ("asset not found: index.html").
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "_env.ps1")

Set-Location $ProjectRoot

$node = (Get-Command node -ErrorAction Stop).Source
$tauri = Join-Path $ProjectRoot "node_modules\@tauri-apps\cli\tauri.js"
$tsc = Join-Path $ProjectRoot "node_modules\typescript\bin\tsc"

if (-not (Test-Path "node_modules")) {
  Write-Host "instalando dependencias..." -ForegroundColor Cyan
  cmd /c "npm install"
}

# --- typecheck (barato, evita compilar o Rust a toa) ------------------------
Write-Host "typecheck..." -ForegroundColor Cyan
& $node $tsc --noEmit
if ($LASTEXITCODE -ne 0) { throw "typecheck falhou - corrija os erros de TypeScript antes do build" }

# --- o app aberto trava o .exe e quebra o link (os error 32 / 5) ----------
# A copia em release\zahrel.exe e so artefato de build: e apagada antes de
# compilar para ninguem reabri-la no meio do build e travar o cargo. O cargo
# gera um .exe novo no fim. O app instalado (AppData\Local\ZAHREL) nao e
# afetado.
$rodando = @(Get-Process -Name "zahrel" -ErrorAction SilentlyContinue)
if ($rodando.Count -gt 0) {
  Write-Host "fechando ZAHREL em execucao (o .exe fica travado durante o build)..." -ForegroundColor Yellow
  $rodando | Stop-Process -Force
  Start-Sleep -Milliseconds 800
}
$exeRelease = Join-Path $SafeRoot "release\zahrel.exe"
if (Test-Path $exeRelease) {
  try { Remove-Item $exeRelease -Force -ErrorAction Stop } catch {
    Write-Host "nao consegui apagar $exeRelease - feche o ZAHREL e rode de novo" -ForegroundColor Red
    throw
  }
}

# --- build + bundle --------------------------------------------------------
Write-Host "compilando frontend e empacotando (pode levar alguns minutos)..." -ForegroundColor Cyan
& $node $tauri build
if ($LASTEXITCODE -ne 0) { throw "tauri build falhou" }

# --- guarda: instalador so serve se o frontend foi embutido ----------------
$index = Join-Path $ProjectRoot "dist\index.html"
if (-not (Test-Path $index)) {
  throw "dist/index.html nao existe - o app instalaria com a tela preta"
}
$assets = @(Get-ChildItem (Join-Path $ProjectRoot "dist\assets") -File -ErrorAction SilentlyContinue)
if ($assets.Count -eq 0) {
  throw "dist/assets vazio - o app instalaria com a tela preta"
}

Write-Host ("frontend ok: " + $assets.Count + " arquivos em dist/assets") -ForegroundColor Green
Write-Host "instaladores em:" -ForegroundColor Green
Write-Host ("  " + (Join-Path $SafeRoot "release\bundle\msi")) -ForegroundColor Green
Write-Host ("  " + (Join-Path $SafeRoot "release\bundle\nsis")) -ForegroundColor Green

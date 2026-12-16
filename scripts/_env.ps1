# Ambiente comum para dev/build no Windows.
# Carregado por dev.ps1 e build.ps1 (dot-source).
#
# Por que existe:
# 1. O toolchain GNU do Rust precisa de dlltool/gcc do MinGW no PATH.
# 2. Caminho com espaco ou acento quebra o linker GNU e o windres (icone do
#    recurso Windows). Por isso o build e um .ico de trabalho ficam em um
#    diretorio ASCII fora da arvore do projeto.

$ProjectRoot = Split-Path $PSScriptRoot -Parent
$SafeRoot = Join-Path $env:USERPROFILE "zahrel-build"
$SafeRootUnix = $SafeRoot -replace '\\', '/'

# --- MinGW + cargo no PATH -------------------------------------------------
$mingw = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin"
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"

if (Test-Path $mingw) {
  $env:PATH = "$mingw;$cargoBin;$env:PATH"
} else {
  Write-Host "[aviso] MinGW nao encontrado. Instale com: winget install BrechtSanders.WinLibs.POSIX.UCRT" -ForegroundColor Yellow
}

# --- target-dir fora do caminho com espaco ---------------------------------
$projectHasSpace = $ProjectRoot -match '\s'
$cargoDir = Join-Path $ProjectRoot ".cargo"
$cargoConfig = Join-Path $cargoDir "config.toml"

if ($projectHasSpace) {
  New-Item -ItemType Directory -Force -Path $cargoDir | Out-Null
  @"
# Gerado por scripts/_env.ps1 -- nao versionar.
# O caminho do projeto tem espaco/acento e o linker GNU do Rust quebra nisso.
[build]
target-dir = "$SafeRootUnix"
"@ | Set-Content -Path $cargoConfig -Encoding utf8
}

# --- icone do recurso Windows precisa de caminho ASCII ---------------------
$iconAscii = Join-Path $SafeRoot "icon.ico"
$iconSource = Join-Path $ProjectRoot "src-tauri\icons\icon.ico"

if ($projectHasSpace -and (Test-Path $iconSource)) {
  New-Item -ItemType Directory -Force -Path $SafeRoot | Out-Null
  Copy-Item $iconSource $iconAscii -Force
  $env:TAURI_CONFIG = '{"bundle":{"icon":["' + ($SafeRootUnix + '/icon.ico') + '","icons/32x32.png","icons/128x128.png","icons/128x128@2x.png","icons/icon.icns"]}}'
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  Write-Host "[aviso] cargo nao encontrado no PATH. Instale o Rust em https://rustup.rs" -ForegroundColor Yellow
}

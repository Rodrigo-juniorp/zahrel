# Roda os testes do nucleo Rust (parsing de NDJSON, persona, skills).
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "_env.ps1")

Set-Location $ProjectRoot

cmd /c "cargo test --manifest-path src-tauri\Cargo.toml"

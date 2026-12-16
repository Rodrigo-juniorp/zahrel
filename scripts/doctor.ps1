# Verifica se o ambiente tem o necessario para o ZAHREL
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

function Test-Tool($name, $hint) {
  $found = Get-Command $name -ErrorAction SilentlyContinue
  if ($found) { Write-Host "[ok]   $name" -ForegroundColor Green }
  else { Write-Host "[falta] $name -> $hint" -ForegroundColor Yellow }
}

Write-Host "`nZAHREL - checagem de ambiente`n" -ForegroundColor Cyan
Test-Tool "node" "instale Node 22+"
Test-Tool "npm" "vem com o Node"
Test-Tool "rustc" "instale Rust (rustup)"
Test-Tool "cargo" "vem com o Rust"
Test-Tool "ollama" "opcional: modelos locais"

Write-Host "`nModelos Ollama disponiveis:" -ForegroundColor Cyan
try { & ollama list } catch { Write-Host "ollama nao respondeu" -ForegroundColor Yellow }

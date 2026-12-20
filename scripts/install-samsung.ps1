param(
  [string]$Target = "",
  [string]$Profile = ""
)

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$extraPaths = @(
  "$env:USERPROFILE\tizen-studio\tools",
  "$env:USERPROFILE\tizen-studio\tools\ide\bin",
  "C:\tizen-studio\tools",
  "C:\tizen-studio\tools\ide\bin"
)
foreach ($p in $extraPaths) {
  if (Test-Path $p) { $env:PATH = "$p;$env:PATH" }
}

foreach ($tool in @("node", "tizen", "sdb")) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    Write-Host "Falta '$tool' en el PATH. Instala Node.js y Tizen Studio CLI." -ForegroundColor Red
    exit 1
  }
}

if ($Target -match '^\d+\.\d+\.\d+\.\d+$') {
  Write-Host "Conectando con tu Samsung TV en $Target..." -ForegroundColor Cyan
  & sdb connect $Target | Out-Null
  $Target = ""
}

function Get-ConnectedTv {
  $lines = & sdb devices 2>$null
  foreach ($line in $lines) {
    if ($line -match '^\s*(\S+)\s+device\s*(\S*)') {
      if ($Matches[2]) { return $Matches[2] }
      return $Matches[1]
    }
  }
  return ""
}

if (-not $Target) {
  $Target = Get-ConnectedTv
  if (-not $Target) {
    $ip = Read-Host "Escribe la IP de tu TV Samsung (ej. 192.168.1.50)"
    if (-not $ip) { Write-Host "No ingresaste una IP." -ForegroundColor Red; exit 1 }
    & sdb connect $ip
    Start-Sleep -Seconds 1
    $Target = Get-ConnectedTv
    if (-not $Target) { $Target = "${ip}:26101" }
  }
}

if (-not $Profile) {
  $profLines = & tizen security-profiles list 2>$null
  foreach ($line in $profLines) {
    if ($line -match '^\s*(\S+)\s+.*Active') { $Profile = $Matches[1]; break }
  }
  if (-not $Profile) {
    foreach ($line in $profLines) {
      if ($line -match '^\s*([A-Za-z0-9._-]+)' -and $Matches[1] -notin @("Loaded", "Name", "========================================")) {
        $Profile = $Matches[1]; break
      }
    }
  }
  if (-not $Profile) {
    Write-Host "No se encontró perfil de certificado en Tizen Studio. Crea uno en Certificate Manager." -ForegroundColor Red
    exit 1
  }
}

Write-Host "============================================" -ForegroundColor Green
Write-Host "  Instalando nexoratv en Samsung Smart TV"
Write-Host "  TV destino  : $Target"
Write-Host "  Certificado : $Profile"
Write-Host "============================================" -ForegroundColor Green

& node scripts/build-tizen.mjs
& tizen package -t wgt -s $Profile -- dist-tizen
$wgt = Get-ChildItem -Path dist-tizen -Filter "*.wgt" | Select-Object -First 1
if (-not $wgt) { Write-Host "No se generó el archivo .wgt firmado." -ForegroundColor Red; exit 1 }

& tizen install -t $Target --name $wgt.Name -- dist-tizen
& tizen run -t $Target -p NexoraTv02.nexoratv
Write-Host "✓ ¡Listo! nexoratv quedó instalada y abierta en tu Samsung Smart TV." -ForegroundColor Green

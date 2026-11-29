param(
  [ValidateSet("mock", "ollama", "gemini")]
  [string]$Provider = "mock",
  [int]$Port = 3000,
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

try {
  $major = [int]((node --version).TrimStart("v").Split(".")[0])
} catch {
  Write-Error "Node.js was not found. Install Node 24 or newer from https://nodejs.org/"
  exit 1
}

if ($major -lt 24) {
  Write-Error "Node 24 or newer is required (found $(node --version))."
  exit 1
}

Set-Location $root

$envFile = Join-Path $root ".env"
$exampleFile = Join-Path $root ".env.example"

if (-not (Test-Path $envFile)) {
  Copy-Item $exampleFile $envFile
  Write-Host "Created .env from .env.example."
}

$providerLineFound = $false
$updatedLines = foreach ($line in (Get-Content $envFile)) {
  if ($line -match "^\s*AI_PROVIDER\s*=") {
    $providerLineFound = $true
    "AI_PROVIDER=$Provider"
  } else {
    $line
  }
}

if (-not $providerLineFound) {
  $updatedLines += "AI_PROVIDER=$Provider"
}

Set-Content -Path $envFile -Value $updatedLines
Write-Host "Using AI_PROVIDER=$Provider (set in .env)."

if (-not $SkipInstall -and -not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "Installing backend dependencies..."
  npm.cmd install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "Building the backend..."
npm.cmd run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$env:PORT = "$Port"
Write-Host ""
Write-Host "Backend will listen on:"
Write-Host "  http://localhost:$Port/api"
Write-Host "  http://<your-LAN-IP>:$Port/api   (use this address in the phone app)"
Write-Host ""
Write-Host "LAN IPv4 addresses detected on this computer:"
$addresses = @(
  Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.PrefixOrigin -ne "WellKnown" } |
    Select-Object -ExpandProperty IPAddress
)

if ($addresses.Count -eq 0) {
  Write-Host "  (none detected - check your network connection)"
} else {
  foreach ($address in $addresses) {
    Write-Host "  $address"
  }
  Write-Host "Prefer a 192.168.x.x / 10.x.x.x Wi-Fi address. Avoid 100.96.x.x (Cloudflare WARP)."
}

Write-Host ""
Write-Host "Open http://localhost:$Port/api/health to confirm the server is up."
Write-Host "Press Ctrl+C to stop the backend."
Write-Host ""

npm.cmd start

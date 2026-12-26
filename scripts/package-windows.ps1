# Cross-platform Watchman-RUST Windows release packager (.zip + SHA-256 checksums)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "Building release binaries (watchman, watchman-cli)..."
cargo build --release --bin watchman --bin watchman-cli

$Dist = Join-Path $Root "dist\windows-x64"
New-Item -ItemType Directory -Force -Path $Dist | Out-Null

Copy-Item (Join-Path $Root "target\release\watchman.exe") -Destination $Dist -Force
Copy-Item (Join-Path $Root "target\release\watchman-cli.exe") -Destination $Dist -Force

$ZipPath = Join-Path $Root "dist\watchman-rust-windows-x64.zip"
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
Compress-Archive -Path (Join-Path $Dist "*") -DestinationPath $ZipPath

$Hash = (Get-FileHash -Algorithm SHA256 $ZipPath).Hash.ToLower()
"$Hash  watchman-rust-windows-x64.zip" | Set-Content (Join-Path $Root "dist\watchman-rust-windows-x64.sha256")
Write-Host "Packaged: $ZipPath (SHA256: $Hash)"

param(
    [switch]$SkipTests,
    [switch]$SkipBuild,
    [switch]$SkipCompanions,
    [switch]$RebuildInmem,
    [switch]$RebuildInveda,
    [switch]$CreateZip,
    [switch]$InstallLocal,
    [string]$ProjectsRoot = "D:\Projects",
    [string]$ExternalBinariesSource = "D:\Projects\watchman\src-tauri\binaries",
    [string]$ResourcesSource = "D:\Projects\watchman\src-tauri\resources",
    [string]$DistDir = "D:\Projects\Watchman-RUST\dist\Watchman-RUST"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host "=== Watchman-RUST Full Production Deployment (All First-Party Apps Built From Source) ===" -ForegroundColor Cyan

function Build-And-Stage {
    param(
        [string]$Label,
        [string]$RepoDir,
        [string[]]$CargoArgs,
        [string]$BuiltExe,
        [string[]]$DestNames
    )
    if (-not (Test-Path $RepoDir)) {
        throw "Source repo missing for ${Label}: $RepoDir"
    }
    Write-Host "  -> Building $Label from $RepoDir ..." -ForegroundColor Yellow
    Push-Location $RepoDir
    try {
        & cargo @CargoArgs
        if ($LASTEXITCODE -ne 0) { throw "Cargo build failed for $Label (exit $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path $BuiltExe)) {
        throw "Expected built binary not found for ${Label}: $BuiltExe"
    }
    foreach ($dname in $DestNames) {
        $dst = Join-Path $DistDir $dname
        Copy-Item -Force $BuiltExe $dst
        Write-Host "     Staged $dname ($([math]::Round((Get-Item $dst).Length / 1MB, 1)) MB)" -ForegroundColor Green
    }
}

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

if (-not $SkipTests) {
    Write-Host "[1/5] Running Watchman-RUST workspace test suite..." -ForegroundColor Yellow
    cargo test -j 1 --workspace
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $SkipCompanions) {
    Write-Host "[2/5] Rebuilding ALL first-party companion apps from source (zero stale binaries)..." -ForegroundColor Yellow
    $IncodeRoot  = Join-Path $ProjectsRoot "incord-code"
    $InagentRoot = Join-Path $ProjectsRoot "inagent"
    $InsiRoot    = Join-Path $ProjectsRoot "insi"
    $InmemRoot   = Join-Path $ProjectsRoot "Inmem"
    $InvedaRoot  = Join-Path $ProjectsRoot "inveda"

    Build-And-Stage -Label "incu (40-tool computer use)" -RepoDir $IncodeRoot `
        -CargoArgs @("build", "-j", "1", "--release", "-p", "incord-desktop", "--bin", "incu") `
        -BuiltExe (Join-Path $IncodeRoot "target\release\incu.exe") -DestNames @("incu.exe")

    Build-And-Stage -Label "incode" -RepoDir $IncodeRoot `
        -CargoArgs @("build", "-j", "1", "--release", "-p", "incord-code", "--bin", "incode") `
        -BuiltExe (Join-Path $IncodeRoot "target\release\incode.exe") -DestNames @("incode.exe")

    Build-And-Stage -Label "insbx (sandbox)" -RepoDir $IncodeRoot `
        -CargoArgs @("build", "-j", "1", "--release", "-p", "incord-sandbox", "--bin", "insbx") `
        -BuiltExe (Join-Path $IncodeRoot "target\release\insbx.exe") -DestNames @("insbx.exe")

    Build-And-Stage -Label "inagent (personal assistant)" -RepoDir $InagentRoot `
        -CargoArgs @("build", "-j", "1", "--release", "-p", "inagent-template-personal", "--bin", "inagent") `
        -BuiltExe (Join-Path $InagentRoot "target\release\inagent.exe") -DestNames @("inagent.exe")

    Build-And-Stage -Label "insi (auditor)" -RepoDir $InsiRoot `
        -CargoArgs @("build", "-j", "1", "--release", "-p", "insi", "--bin", "insi") `
        -BuiltExe (Join-Path $InsiRoot "target\release\insi.exe") -DestNames @("insi.exe")

    if ($RebuildInveda -or -not (Test-Path (Join-Path $DistDir "inveda.exe"))) {
        Build-And-Stage -Label "inveda" -RepoDir $InvedaRoot `
            -CargoArgs @("build", "-j", "1", "--release", "-p", "inveda") `
            -BuiltExe (Join-Path $InvedaRoot "target\release\inveda.exe") -DestNames @("inveda.exe")
    }

    if ($RebuildInmem -or -not (Test-Path (Join-Path $DistDir "inmem.exe"))) {
        Build-And-Stage -Label "inmem (gpu + owner_push)" -RepoDir $InmemRoot `
            -CargoArgs @("build", "-j", "1", "--release", "--features", "owner_push,gpu") `
            -BuiltExe (Join-Path $InmemRoot "target\release\inmem.exe") -DestNames @("inmem.exe")
    }
    $LegacyInmem = Join-Path $DistDir "incord-memory-service.exe"
    if (Test-Path $LegacyInmem) {
        Remove-Item -Force $LegacyInmem -ErrorAction SilentlyContinue
    }
    $StagedInmem = Join-Path $DistDir "inmem.exe"
    if (Test-Path $StagedInmem) {
        $InmemBytes = [System.IO.File]::ReadAllBytes($StagedInmem)
        $InmemAscii = [System.Text.Encoding]::ASCII.GetString($InmemBytes)
        foreach ($marker in @(
            @{ Name = "Web Push (owner_push)"; Text = "owner: auto-provisioned a VAPID keypair for Web Push" },
            @{ Name = "GPU accelerator (gpu)"; Text = "embed: GPU warmed " }
        )) {
            if (-not $InmemAscii.Contains($marker.Text)) {
                throw "Staged inmem.exe is missing required feature marker '$($marker.Name)'. Re-run with -RebuildInmem (uses --features owner_push,gpu)."
            }
        }
        Write-Host "     Verified inmem.exe markers: Web Push (owner_push) + GPU accelerator (gpu)" -ForegroundColor Green
    }
}

if (-not $SkipBuild) {
    Write-Host "[3/5] Building optimized release Watchman (watchman.exe + watchman-cli.exe --release)..." -ForegroundColor Yellow
    # Build both `watchman` (`watchman-desktop`) and `watchman-cli` workspace binaries sequentially.
    cargo build -j 1 --release --bin watchman --bin watchman-cli
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$ReleaseExe = Join-Path $RepoRoot "target\release\watchman.exe"
$ReleaseCliExe = Join-Path $RepoRoot "target\release\watchman-cli.exe"
if (-not (Test-Path $ReleaseExe)) {
    throw "Release binary not found at $ReleaseExe"
}

Write-Host "[4/5] Staging Watchman + watchman-cli + external tools + resources into $DistDir ..." -ForegroundColor Yellow
Copy-Item -Force $ReleaseExe (Join-Path $DistDir "watchman.exe")
if (Test-Path $ReleaseCliExe) {
    Copy-Item -Force $ReleaseCliExe (Join-Path $DistDir "watchman-cli.exe")
    Write-Host "     Staged watchman-cli.exe ($([math]::Round((Get-Item (Join-Path $DistDir 'watchman-cli.exe')).Length / 1MB, 1)) MB)" -ForegroundColor Green
}
$LegacyExe = Join-Path $DistDir "watchman-desktop.exe"
if (Test-Path $LegacyExe) {
    Remove-Item -Force $LegacyExe -ErrorAction SilentlyContinue
}
$MuiCachePath = "HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\MuiCache"
if (Test-Path $MuiCachePath) {
    (Get-Item $MuiCachePath).Property |
        Where-Object { $_ -like "*Watchman-RUST*watchman*.exe*" } |
        ForEach-Object { Remove-ItemProperty -Path $MuiCachePath -Name $_ -ErrorAction SilentlyContinue }
}

# External third-party release binaries only (all first-party apps are built fresh from source above)
$ExternalSidecars = @(
    "web-reader",
    "mailpit",
    "gitleaks",
    "trivy"
)

$StagedCount = 0
foreach ($name in $ExternalSidecars) {
    $srcTriple = Join-Path $ExternalBinariesSource "$name-x86_64-pc-windows-msvc.exe"
    $srcPlain  = Join-Path $ExternalBinariesSource "$name.exe"
    $dst       = Join-Path $DistDir "$name.exe"
    $src = if (Test-Path $srcTriple) { $srcTriple } elseif (Test-Path $srcPlain) { $srcPlain } else { $null }
    if ($null -eq $src) {
        if (-not (Test-Path $dst)) {
            Write-Warning "External sidecar missing in ${ExternalBinariesSource}: $name"
        }
        continue
    }
    $needCopy = $true
    if (Test-Path $dst) {
        $sInfo = Get-Item $src
        $dInfo = Get-Item $dst
        if ($sInfo.Length -eq $dInfo.Length -and $sInfo.LastWriteTimeUtc -eq $dInfo.LastWriteTimeUtc) {
            $needCopy = $false
        }
    }
    if ($needCopy) {
        try {
            Copy-Item -Force $src $dst
        } catch {
            Write-Warning "Could not overwrite running sidecar $dst (already in use); keeping existing copy."
        }
    }
    $StagedCount++
}

if (Test-Path $ResourcesSource) {
    $DstRes = Join-Path $DistDir "resources"
    New-Item -ItemType Directory -Force -Path $DstRes | Out-Null
    foreach ($sub in @("whiteboard", "voice", "inbrowse-marketplace")) {
        $srcSub = Join-Path $ResourcesSource $sub
        if (Test-Path $srcSub) {
            $dstSub = Join-Path $DstRes $sub
            Copy-Item -Recurse -Force $srcSub $dstSub
        }
    }
}

$VerifyScript = Join-Path $PSScriptRoot "verify-all-apis.ps1"
if (Test-Path $VerifyScript) {
    Copy-Item -Force $VerifyScript (Join-Path $DistDir "verify-all-apis.ps1")
}

$TotalMb = [math]::Round(((Get-ChildItem -Recurse -File $DistDir | Measure-Object -Property Length -Sum).Sum / 1MB), 1)
Write-Host "[5/5] Staged watchman.exe + all source-built apps + $StagedCount/$($ExternalSidecars.Count) external sidecars ($TotalMb MB) -> $DistDir" -ForegroundColor Green

if ($InstallLocal) {
    # Install the full bundle into `%LOCALAPPDATA%\Incord\Watchman`, `%LOCALAPPDATA%\Incord\bin`,
    # and user `~/.incord/bin`, add both dirs to User PATH, and create Desktop/Start Menu shortcuts.
    $InstallDir = Join-Path $env:LOCALAPPDATA "Incord\Watchman"
    $InstallBin = Join-Path $env:LOCALAPPDATA "Incord\bin"
    New-Item -ItemType Directory -Force -Path $InstallDir, $InstallBin | Out-Null
    Get-ChildItem $DistDir -Filter "*.exe" | ForEach-Object {
        Copy-Item -Force $_.FullName (Join-Path $InstallDir $_.Name)
    }
    if (Test-Path (Join-Path $DistDir "resources")) {
        Copy-Item -Recurse -Force (Join-Path $DistDir "resources") (Join-Path $InstallDir "resources")
    }
    foreach ($b in @("inmem.exe","watchman-cli.exe","inagent.exe","insi.exe","incode.exe","incu.exe","insbx.exe")) {
        $src = Join-Path $InstallDir $b
        if (Test-Path $src) {
            Copy-Item -Force $src (Join-Path $InstallBin $b)
        }
    }
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @($userPath -split ';' | Where-Object { $_.Trim() -ne "" })
    $changed = $false
    foreach ($dirToAdd in @($InstallBin, $InstallDir)) {
        if (-not ($parts | Where-Object { $_.TrimEnd('\').Equals($dirToAdd.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase) })) {
            $parts += $dirToAdd
            $changed = $true
        }
    }
    if ($changed) {
        [Environment]::SetEnvironmentVariable("Path", ($parts -join ';'), "User")
        Write-Host "Added $InstallBin and $InstallDir to User PATH" -ForegroundColor Green
    }
    $wsh = New-Object -ComObject WScript.Shell
    foreach ($lnkPath in @(
        (Join-Path ([Environment]::GetFolderPath("Desktop")) "Watchman.lnk"),
        (Join-Path ([Environment]::GetFolderPath("Programs")) "Watchman.lnk")
    )) {
        $sc = $wsh.CreateShortcut($lnkPath)
        $sc.TargetPath = Join-Path $InstallDir "watchman.exe"
        $sc.WorkingDirectory = $InstallDir
        $sc.IconLocation = (Join-Path $InstallDir "watchman.exe") + ",0"
        $sc.Description = "Watchman — Incord AI Native Workspace"
        $sc.Save()
    }
    Write-Host "Installed Watchman + shortcuts + PATH ($InstallDir / $InstallBin)" -ForegroundColor Green
}

if ($CreateZip) {
    $ZipPath = Join-Path (Split-Path -Parent $DistDir) "Watchman-RUST-windows-x64.zip"
    if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
    Compress-Archive -Path "$DistDir\*" -DestinationPath $ZipPath -CompressionLevel Optimal
    Write-Host "Created portable archive: $ZipPath" -ForegroundColor Green
}

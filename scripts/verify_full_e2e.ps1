# Watchman-RUST Full Live End-to-End Verification (REAL binaries, ZERO mocks)
# Tests:
#   1. Process tree & GPU-only Inmem health (search=gpu, rerank=gpu, fallback=null)
#   2. Real Antigravity PreToolUse & PostToolUse hooks ("Path", "Content", "Replacement", "Edits")
#      - Rule 4 secret file block (.env), #[allow] suppression block, new-project docs gate
#      - PostToolUse Touched recording -> Auditor candidate eligibility (static_audit + AI auditor)
#   3. Real Intelligent HTTP Auto-Serve Memory (0 MCP): deploy topic docs/code/facts without MCP
#   4. Real New-Project (0 sessions/facts, docs gate) vs Old-Project flow
#   5. Real Proxy Level 3 config + Auditor settings on Watchman-RUST
#   6. Real Insi Windows verbatim \\?\ git clone (no "hostname contains invalid characters")
#   7. Real watchman-cli app --help (TOOL_ACTIONS) & UTF-8 BOM --input - parsing
#   8. Full 77-endpoint live API verification (scripts/verify_live_apis.ps1)

param(
    [string]$RepoRoot = ''
)

$ErrorActionPreference = 'Stop'

# Derive repo root from $PSScriptRoot so isolated worktrees/checkouts verify their own binaries and scripts.
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$distDir = Join-Path $RepoRoot 'dist\Watchman-RUST'
$inmemExe = Join-Path $distDir 'inmem.exe'
$insiExe = Join-Path $distDir 'insi.exe'
$cliExe = Join-Path $distDir 'watchman-cli.exe'
$baseUrl = 'http://127.0.0.1:9180'

# Load local owner bearer token and app key headers safely (tolerates 0-byte files under PS 5.1).
$tokPath = Join-Path $env:USERPROFILE '.incord\owner.token'
$appKeyPath = Join-Path $env:USERPROFILE '.incord\owner_app.key'
$hdr = @{}
if (Test-Path $tokPath) {
    $tokVal = ([string](Get-Content $tokPath -Raw)).Trim()
    if ($tokVal) { $hdr['Authorization'] = "Bearer $tokVal" }
}
if (Test-Path $appKeyPath) {
    $appVal = ([string](Get-Content $appKeyPath -Raw)).Trim()
    if ($appVal) { $hdr['x-incord-owner-key'] = $appVal }
}

$passed = 0
$failed = 0
$failures = New-Object System.Collections.Generic.List[string]

# Records one live E2E assertion pass or failure and logs its diagnostic summary.
# Topic: verification
function Assert-Check {
    param(
        [string]$Name,
        [bool]$Ok,
        [string]$Detail = ''
    )
    if ($Ok) {
        $script:passed++
        Write-Host ("PASS  {0,-58} {1}" -f $Name, $Detail) -ForegroundColor Green
    } else {
        $script:failed++
        $script:failures.Add("$Name — $Detail")
        Write-Host ("FAIL  {0,-58} {1}" -f $Name, $Detail) -ForegroundColor Red
    }
}

# Invokes the real inmem CLI hook binary with UTF-8 (no-BOM) JSON redirected to stdin, enforces
# a hard 15s timeout with process-tree cleanup, and reads output strictly as UTF-8.
# Topic: verification
function Invoke-InmemHook {
    param(
        [string[]]$HookArgs,
        [hashtable]$Payload,
        [string]$WorkingDir
    )
    if (-not (Test-Path $inmemExe)) {
        return [pscustomobject]@{
            ExitCode = -1
            TimedOut = $false
            Stdout   = ''
            Stderr   = "Missing inmem binary: $inmemExe"
        }
    }
    $json = $Payload | ConvertTo-Json -Depth 12 -Compress
    $inFile = Join-Path $env:TEMP ("wm-hook-in-" + [guid]::NewGuid().ToString('N') + ".json")
    $outFile = Join-Path $env:TEMP ("wm-hook-out-" + [guid]::NewGuid().ToString('N') + ".txt")
    $errFile = Join-Path $env:TEMP ("wm-hook-err-" + [guid]::NewGuid().ToString('N') + ".txt")
    $p = $null
    try {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($inFile, $json, $utf8NoBom)
        $argStr = ($HookArgs -join ' ')
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = 'cmd.exe'
        $psi.Arguments = "/c `"`"$inmemExe`" $argStr < `"$inFile`" > `"$outFile`" 2> `"$errFile`"`""
        $psi.WorkingDirectory = $WorkingDir
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($psi)
        $exited = $p.WaitForExit(15000)
        if (-not $exited) {
            try { & taskkill /T /F /PID $p.Id 2>&1 | Out-Null } catch {}
            try { $p.WaitForExit(3000) | Out-Null } catch {}
            return [pscustomobject]@{
                ExitCode = -1
                TimedOut = $true
                Stdout   = ''
                Stderr   = "Hook timed out after 15000ms: $argStr"
            }
        }
        $stdout = if (Test-Path $outFile) { [System.IO.File]::ReadAllText($outFile, [System.Text.Encoding]::UTF8) } else { '' }
        $stderr = if (Test-Path $errFile) { [System.IO.File]::ReadAllText($errFile, [System.Text.Encoding]::UTF8) } else { '' }
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            TimedOut = $false
            Stdout   = $stdout
            Stderr   = $stderr
        }
    } finally {
        if ($null -ne $p) { $p.Dispose() }
        Remove-Item -Force -ErrorAction SilentlyContinue $inFile, $outFile, $errFile
    }
}

# Runs a native executable with stderr safely merged under ErrorActionPreference=Continue
# while restoring the caller's ErrorActionPreference in finally and checking binary presence.
# Topic: verification
function Invoke-NativeCaptured {
    param(
        [string]$ExePath,
        [string[]]$ExeArgs
    )
    if (-not (Test-Path $ExePath)) {
        return [pscustomobject]@{
            ExitCode = -1
            Output   = "Missing binary: $ExePath"
        }
    }
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = 0
        $out = & $ExePath @ExeArgs 2>&1 | Out-String
        $code = if ($null -eq $LASTEXITCODE) { -1 } else { [int]$LASTEXITCODE }
        return [pscustomobject]@{
            ExitCode = $code
            Output   = $out
        }
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

# Verifies a PreToolUse hook explicitly denied the tool call for the expected guard reason
# (never passes on a permissive `"allow"` decision, timeout, or missing binary error).
# Topic: verification
function Test-PreToolDeniedForReason {
    param(
        [pscustomobject]$HookResult,
        [string]$ReasonRegex
    )
    if ($null -eq $HookResult -or $HookResult.TimedOut) {
        return $false
    }
    $combined = ($HookResult.Stdout + "`n" + $HookResult.Stderr)
    $hasAllow = ($combined -match '"decision"\s*:\s*"allow"' -or $combined -match '"permissionDecision"\s*:\s*"allow"')
    $hasDeny = ($combined -match '"decision"\s*:\s*"deny"' -or $combined -match '"permissionDecision"\s*:\s*"deny"' -or $combined -match 'BLOCKED')
    return ((-not $hasAllow) -and $hasDeny -and ($combined -match $ReasonRegex))
}

$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$tmpRoot = Join-Path $env:TEMP "wm-real-e2e-$stamp"
$newProj = Join-Path $tmpRoot 'fresh-new-proj'
$oldProj = Join-Path $tmpRoot 'existing-old-proj'
$insiRepo = Join-Path $tmpRoot 'insi-clone-test'
$newProjId = $null
$oldProjId = $null

try {
    New-Item -ItemType Directory -Force -Path $newProj, $oldProj, $insiRepo | Out-Null

    Write-Host "`n=== 0. Deployed Release Binaries Presence ===" -ForegroundColor Cyan
    Assert-Check 'inmem.exe exists in dist/Watchman-RUST' (Test-Path $inmemExe) $inmemExe
    Assert-Check 'insi.exe exists in dist/Watchman-RUST' (Test-Path $insiExe) $insiExe
    Assert-Check 'watchman-cli.exe exists in dist/Watchman-RUST' (Test-Path $cliExe) $cliExe

    Write-Host "`n=== 1. Companion Process Tree & GPU-Only Inmem Health ===" -ForegroundColor Cyan
    # Collect all running watchman PIDs so short-lived CLI `inmem hook` processes cannot mask the child daemon.
    $wmPids = @(Get-Process -Name watchman -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    Assert-Check 'watchman.exe running' ($wmPids.Count -gt 0) $(if ($wmPids.Count -gt 0) { "PIDs=$($wmPids -join ',')" } else { 'not running' })

    $inmemChild = Get-CimInstance Win32_Process -Filter "Name='inmem.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $wmPids -contains $_.ParentProcessId } |
        Select-Object -First 1
    Assert-Check 'inmem.exe daemon running inside Watchman process tree' ($null -ne $inmemChild) $(if ($inmemChild) { "PID=$($inmemChild.ProcessId) PPID=$($inmemChild.ParentProcessId)" } else { 'no child inmem.exe under watchman.exe' })

    # Read GPU accelerator state from the `models` array (`name=search|rerank`, `backend=gpu`).
    $health = Invoke-RestMethod "$baseUrl/v1/memory/health" -Headers $hdr -TimeoutSec 5
    $accSearch = [string]($health.models | Where-Object { $_.name -eq 'search' } | Select-Object -First 1 -ExpandProperty backend)
    $accRerank = [string]($health.models | Where-Object { $_.name -eq 'rerank' } | Select-Object -First 1 -ExpandProperty backend)
    $accFb = $health.accelerator_fallback
    Assert-Check 'inmem GPU health (search=gpu, rerank=gpu, fallback=null)' `
        ($accSearch -eq 'gpu' -and $accRerank -eq 'gpu' -and $null -eq $accFb) `
        "search=$accSearch rerank=$accRerank fallback=$accFb"

    Write-Host "`n=== 2. Real New-Project vs Old-Project Registration & Gates ===" -ForegroundColor Cyan
    # Register the brand-new empty folder via the live project registry endpoint.
    $regNew = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/registry/projects" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ folder = $newProj; name = "e2e-new-$stamp"; new_project = $true } | ConvertTo-Json -Compress)
    $newProjId = if ($regNew.project.id) { $regNew.project.id } else { $regNew.id }
    $newStatus = Invoke-RestMethod "$baseUrl/v1/memory/project/status?cwd=$([uri]::EscapeDataString($newProj))" -Headers $hdr
    # Verify non-null fields explicitly so missing/renamed API properties cannot null-coerce to 0/$false.
    $newStatusOk = ($null -ne $newStatus.sessions_count -and $newStatus.sessions_count -eq 0 `
        -and $null -ne $newStatus.project_facts -and $newStatus.project_facts -eq 0 `
        -and $null -ne $newStatus.orient_needed -and $newStatus.orient_needed -eq $false)
    Assert-Check 'Brand-new project has 0 sessions/facts and skips orient gate' `
        $newStatusOk "sessions=$($newStatus.sessions_count) facts=$($newStatus.project_facts) orient_needed=$($newStatus.orient_needed)"

    # Real Antigravity write_file with capitalized "Path" on brand-new empty project -> must be explicitly denied by docs/new_project gate!
    $newWriteEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = "e2e-new-$stamp"
        cwd             = $newProj
        workspacePaths  = @($newProj)
        toolCall        = @{
            name = 'write_file'
            args = @{
                Path    = (Join-Path $newProj 'src\main.rs')
                Content = "fn main() { println!(`"hi`"); }"
            }
        }
    }
    $newGateRes = Invoke-InmemHook -HookArgs @('hook', 'pre-tool', '--agy') -Payload $newWriteEv -WorkingDir $newProj
    Assert-Check 'New-project docs gate explicitly denies Antigravity write_file' `
        (Test-PreToolDeniedForReason -HookResult $newGateRes -ReasonRegex 'docs|PRD|new.project|layout|comment') `
        "exit=$($newGateRes.ExitCode) timedOut=$($newGateRes.TimedOut)"

    # Create real existing ("old") git project with docs + source file
    git -C $oldProj init -q
    git -C $oldProj config user.name 'e2e'
    git -C $oldProj config user.email 'e2e@localhost'
    New-Item -ItemType Directory -Force -Path (Join-Path $oldProj 'src'), (Join-Path $oldProj 'docs') | Out-Null
    Set-Content -Path (Join-Path $oldProj 'Cargo.toml') -Value "[package]`nname = `"e2e-old`"`nversion = `"0.1.0`"`nedition = `"2021`""
    Set-Content -Path (Join-Path $oldProj 'docs\PRD.md') -Value "# PRD`nReal E2E test project."
    Set-Content -Path (Join-Path $oldProj 'src\lib.rs') -Value "/// Demo helper.`npub fn add(a: i32, b: i32) -> i32 { a + b }"
    git -C $oldProj add -A
    git -C $oldProj commit -q -m 'init e2e project'
    # Register the existing git project via the live project registry endpoint.
    $regOld = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/registry/projects" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ folder = $oldProj; name = "e2e-old-$stamp" } | ConvertTo-Json -Compress)
    $oldProjId = if ($regOld.project.id) { $regOld.project.id } else { $regOld.id }
    Assert-Check 'Existing project registered cleanly' (-not [string]::IsNullOrWhiteSpace($oldProjId)) "id=$oldProjId"

    Write-Host "`n=== 3. Real Antigravity Guards & PostToolUse Touched -> Auditor ===" -ForegroundColor Cyan
    $oldSid = "e2e-old-sess-$stamp"
    Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/session/entry" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ session_id = $oldSid; workspace = ($oldProj -replace '\\', '/'); category = 'state'; line = 'E2E guard and auditor test'; topic = 'deploy' } | ConvertTo-Json -Compress) | Out-Null

    # 3a. Rule 4: Antigravity write_file targeting .env (capital "Path") MUST hard-deny with Rule 4 / .env reason
    $envEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
        cwd             = $oldProj
        workspacePaths  = @($oldProj)
        toolCall        = @{
            name = 'write_file'
            args = @{
                Path    = (Join-Path $oldProj '.env')
                Content = "SECRET_KEY=topsecret123"
            }
        }
    }
    $envRes = Invoke-InmemHook -HookArgs @('hook', 'pre-tool', '--agy') -Payload $envEv -WorkingDir $oldProj
    Assert-Check 'Rule 4 explicitly denies Antigravity write_file to .env' `
        (Test-PreToolDeniedForReason -HookResult $envRes -ReasonRegex 'Rule 4|secret|credential|\.env') `
        "exit=$($envRes.ExitCode) timedOut=$($envRes.TimedOut)"

    # 3b. Suppression guard: Antigravity edit_file adding #[allow(dead_code)] ("Path"+"Replacement") MUST hard-deny
    $supEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
        cwd             = $oldProj
        workspacePaths  = @($oldProj)
        toolCall        = @{
            name = 'edit_file'
            args = @{
                Path        = (Join-Path $oldProj 'src\lib.rs')
                Target      = 'pub fn add(a: i32, b: i32) -> i32 { a + b }'
                Replacement = "#[allow(dead_code)]`npub fn add(a: i32, b: i32) -> i32 { a + b }"
            }
        }
    }
    $supRes = Invoke-InmemHook -HookArgs @('hook', 'pre-tool', '--agy') -Payload $supEv -WorkingDir $oldProj
    Assert-Check 'Suppression guard explicitly denies Antigravity #[allow]' `
        (Test-PreToolDeniedForReason -HookResult $supRes -ReasonRegex 'suppression|warning|#\[allow') `
        "exit=$($supRes.ExitCode) timedOut=$($supRes.TimedOut)"

    # 3c. PostToolUse: Antigravity edit_file ("Path") MUST record Category::Touched for Auditor!
    $postEv = @{
        hook_event_name = 'PostToolUse'
        conversationId  = $oldSid
        cwd             = $oldProj
        workspacePaths  = @($oldProj)
        toolCall        = @{
            name = 'edit_file'
            args = @{
                Path        = (Join-Path $oldProj 'src\lib.rs')
                Target      = 'a + b'
                Replacement = 'a.saturating_add(b)'
            }
        }
        toolResponse    = @{ is_error = $false; output = 'Applied edit' }
    }
    $postRes = Invoke-InmemHook -HookArgs @('hook', 'code-edit') -Payload $postEv -WorkingDir $oldProj
    $sessList = Invoke-RestMethod "$baseUrl/v1/memory/sessions?cwd=$([uri]::EscapeDataString($oldProj))&limit=5" -Headers $hdr
    $touchedEntries = @($sessList.sessions | ForEach-Object { $_.entries } | Where-Object { $_.category -eq 'Touched' })
    Assert-Check 'PostToolUse records Category::Touched for Antigravity ("Path")' `
        ((-not $postRes.TimedOut) -and $postRes.ExitCode -eq 0 -and $touchedEntries.Count -ge 1) `
        "touched_count=$($touchedEntries.Count)"

    # 3d. Non-product utility folders (`scripts/`, `backup/`, `temp/`) skip docs/comment gates,
    #     while Rule 4 secret/credential blocks remain strictly enforced everywhere (e.g. `scripts/.env`).
    $utilEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
        cwd             = $oldProj
        workspacePaths  = @($oldProj)
        toolCall        = @{
            name = 'write_file'
            args = @{
                Path    = (Join-Path $oldProj 'scripts\helper.rs')
                Content = "fn quick_script() { println!(`"ok`"); }"
            }
        }
    }
    $utilRes = Invoke-InmemHook -HookArgs @('hook', 'pre-tool', '--agy') -Payload $utilEv -WorkingDir $oldProj
    $utilCombined = ($utilRes.Stdout + "`n" + $utilRes.Stderr)
    $utilAllowed = ((-not $utilRes.TimedOut) -and ($utilCombined -notmatch '"decision"\s*:\s*"deny"' -and $utilCombined -notmatch 'BLOCKED'))
    Assert-Check 'Non-product scripts/ folder skips docs/comment guards' $utilAllowed "exit=$($utilRes.ExitCode)"

    $utilSecretEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
        cwd             = $oldProj
        workspacePaths  = @($oldProj)
        toolCall        = @{
            name = 'write_file'
            args = @{
                Path    = (Join-Path $oldProj 'scripts\.env')
                Content = "API_SECRET=leak123"
            }
        }
    }
    $utilSecretRes = Invoke-InmemHook -HookArgs @('hook', 'pre-tool', '--agy') -Payload $utilSecretEv -WorkingDir $oldProj
    Assert-Check 'Rule 4 still hard-denies secrets inside scripts/.env' `
        (Test-PreToolDeniedForReason -HookResult $utilSecretRes -ReasonRegex 'Rule 4|secret|credential|\.env') `
        "exit=$($utilSecretRes.ExitCode)"

    Write-Host "`n=== 4. Real Intelligent HTTP Auto-Serve Memory (0 MCP) ===" -ForegroundColor Cyan
    # Seed two distinct deploy facts in oldProj memory using the exact lesson_write schema.
    Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/lesson_write" -Headers $hdr -ContentType 'application/json' -Body (@{
        kind   = 'fact'
        cwd    = $oldProj
        topic  = 'deploy'
        record = @{
            topic = 'deploy'
            text  = 'Deploy e2e-old by running scripts/deploy-prod.sh to host prod-box-99.'
        }
    } | ConvertTo-Json -Depth 6 -Compress) | Out-Null
    Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/lesson_write" -Headers $hdr -ContentType 'application/json' -Body (@{
        kind   = 'fact'
        cwd    = $oldProj
        topic  = 'deploy'
        record = @{
            topic = 'deploy'
            text  = 'Never ship before verifying cargo test passes.'
        }
    } | ConvertTo-Json -Depth 6 -Compress) | Out-Null

    # Verify BOTH distinct seeded facts persisted in project memory items.
    $projFacts = Invoke-RestMethod "$baseUrl/v1/memory/items?project=$([uri]::EscapeDataString($oldProjId))&kind=fact" -Headers $hdr
    $factsJson = $projFacts | ConvertTo-Json -Depth 6 -Compress
    Assert-Check 'Both seeded deploy facts persisted in project memory over HTTP' `
        (($factsJson -match 'prod-box-99') -and ($factsJson -match 'cargo test')) "len=$($factsJson.Length)"

    # Verify HTTP user-prompt hook auto-serves specific deploy docs/code on this repo without MCP (never generic header match).
    $promptEv = @{
        hook_event_name = 'PreInvocation'
        conversationId  = "e2e-autoserve-$stamp"
        invocationNum   = 2
        cwd             = $RepoRoot
        workspacePaths  = @($RepoRoot)
        lastUserInput   = 'how do we build and deploy watchman-rust release binary'
    }
    $autoRes = Invoke-InmemHook -HookArgs @('hook', 'user-prompt', '--agy') -Payload $promptEv -WorkingDir $RepoRoot
    $autoMatched = ($autoRes.Stdout -match 'deploy-release\.ps1|release process|package-windows\.ps1')
    Assert-Check 'HTTP hook auto-serves specific deploy docs/code without MCP' `
        ((-not $autoRes.TimedOut) -and $autoRes.ExitCode -eq 0 -and $autoMatched) `
        "stdout_len=$($autoRes.Stdout.Length)"

    Write-Host "`n=== 5. Real Proxy Level 3 & Auditor Settings on Watchman-RUST ===" -ForegroundColor Cyan
    $wmProj = [uri]::EscapeDataString($RepoRoot)
    $auditCfg = Invoke-RestMethod "$baseUrl/v1/memory/settings/audit?cwd=$wmProj" -Headers $hdr
    Assert-Check 'Watchman-RUST Auditor enabled on gemini-4-carbon' `
        ([bool]$auditCfg.settings.enabled -and $auditCfg.resolved.model -eq 'gemini-4-carbon') `
        "enabled=$($auditCfg.settings.enabled) model=$($auditCfg.resolved.model)"

    # Verify Watchman-RUST Proxy is strictly at Level 3 (`mode=decide`, `auto_max_severity=5`, authority `level=3`),
    # catching silent downgrades to Proxy 1 that previously only checked `mode == decide`.
    $proxyCfg = Invoke-RestMethod "$baseUrl/v1/owner/proxy" -Headers $hdr
    $wmBrief = $proxyCfg.briefs | Where-Object { $_.project -match 'Watchman-RUST' } | Select-Object -First 1
    $wmAuth = Invoke-RestMethod "$baseUrl/v1/owner/proxy/authority?project=$wmProj" -Headers $hdr
    Assert-Check 'Watchman-RUST Proxy brief configured at Level 3 / decide (sev=5)' `
        ($null -ne $wmBrief -and $wmBrief.decision.mode -eq 'decide' -and $wmBrief.decision.auto_max_severity -eq 5 -and $wmAuth.level -eq 3) `
        "mode=$($wmBrief.decision.mode) sev=$($wmBrief.decision.auto_max_severity) level=$($wmAuth.level) paused=$($wmBrief.paused)"

    Write-Host "`n=== 6. Real Insi Windows Verbatim \\?\ Path Git Clone Test ===" -ForegroundColor Cyan
    git -C $insiRepo init -q
    git -C $insiRepo config user.name 'e2e'
    git -C $insiRepo config user.email 'e2e@localhost'
    Set-Content -Path (Join-Path $insiRepo 'README.md') -Value '# Insi Clone E2E'
    # Seed a minimal .insi/config.toml so `insi heartbeat` executes a real local `git clone` on Windows paths.
    New-Item -ItemType Directory -Force -Path (Join-Path $insiRepo '.insi') | Out-Null
    Set-Content -Path (Join-Path $insiRepo '.insi\config.toml') -Value "test_cmd = `"cmd /c echo ok`"`n"
    git -C $insiRepo add -A
    git -C $insiRepo commit -q -m 'init'
    $docRun = Invoke-NativeCaptured -ExePath $insiExe -ExeArgs @('doctor', '--repo', $insiRepo, '--work', (Join-Path $tmpRoot 'insi-work'))
    Assert-Check 'insi.exe doctor runs cleanly on Windows repo' `
        ($docRun.ExitCode -eq 0 -and $docRun.Output -match 'Insi:' -and $docRun.Output -notmatch 'hostname contains invalid characters') `
        "exit=$($docRun.ExitCode)"
    $hbRun = Invoke-NativeCaptured -ExePath $insiExe -ExeArgs @('heartbeat', '--repo', $insiRepo, '--once', '--offline')
    Assert-Check 'insi.exe heartbeat/git-clone has zero \\?\ hostname errors' `
        ($hbRun.Output -notmatch 'Missing binary|hostname contains invalid characters') "exit=$($hbRun.ExitCode)"

    Write-Host "`n=== 7. Real watchman-cli app --help & UTF-8 BOM Stdin ===" -ForegroundColor Cyan
    $helpRun = Invoke-NativeCaptured -ExePath $cliExe -ExeArgs @('app', '--help')
    Assert-Check 'watchman-cli app --help lists TOOL_ACTIONS (browser.look/terminal.open)' `
        ($helpRun.ExitCode -eq 0 -and $helpRun.Output -match 'browser\.look' -and $helpRun.Output -match 'terminal\.open') `
        "exit=$($helpRun.ExitCode)"

    # Send UTF-8 BOM JSON to watchman-cli with async stdout+stderr reads and hard timeout cleanup.
    $pCli = $null
    $cliTimedOut = $false
    $cliCombined = ''
    try {
        $psiCli = New-Object System.Diagnostics.ProcessStartInfo
        $psiCli.FileName = $cliExe
        $psiCli.Arguments = 'app browser.tabs --input -'
        $psiCli.RedirectStandardInput = $true
        $psiCli.RedirectStandardOutput = $true
        $psiCli.RedirectStandardError = $true
        $psiCli.UseShellExecute = $false
        $psiCli.CreateNoWindow = $true
        $pCli = [System.Diagnostics.Process]::Start($psiCli)
        $outTask = $pCli.StandardOutput.ReadToEndAsync()
        $errTask = $pCli.StandardError.ReadToEndAsync()
        $utf8Bom = New-Object System.Text.UTF8Encoding($true)
        $swCli = New-Object System.IO.StreamWriter($pCli.StandardInput.BaseStream, $utf8Bom)
        $swCli.Write('{}')
        $swCli.Close()
        if (-not $pCli.WaitForExit(10000)) {
            $cliTimedOut = $true
            try { $pCli.Kill() } catch {}
            try { $pCli.WaitForExit(2000) | Out-Null } catch {}
        } else {
            $cliCombined = ($outTask.GetAwaiter().GetResult() + "`n" + $errTask.GetAwaiter().GetResult()).Trim()
        }
    } finally {
        if ($null -ne $pCli) { $pCli.Dispose() }
    }
    Assert-Check 'watchman-cli strips UTF-8 BOM on --input - (no Invalid JSON)' `
        ((-not $cliTimedOut) -and ($cliCombined -match 'control endpoint|token') -and ($cliCombined -notmatch 'Invalid JSON')) `
        $cliCombined

    Write-Host "`n=== 8. Full 77-Endpoint Live Companion API Verification ===" -ForegroundColor Cyan
    $liveApiScript = Join-Path $RepoRoot 'scripts\verify_live_apis.ps1'
    powershell -NoProfile -ExecutionPolicy Bypass -File $liveApiScript
    Assert-Check 'scripts/verify_live_apis.ps1 (77 endpoints)' ($LASTEXITCODE -eq 0) "exit=$LASTEXITCODE"

    Write-Host "`n=== 9. Universal Owner DNA Observer, Topic Graph & Spam-Free Notes ===" -ForegroundColor Cyan
    $obsPayload = @{
        observations = @(
            @{
                role        = 'user'
                platform    = 'coding_station'
                text        = "Owner E2E preference check $stamp — prefer fast minimalist Rust UI."
                source_ref  = "coding-station:e2e-$stamp"
                topic_label = 'watchman rust ui'
            }
        )
    } | ConvertTo-Json -Depth 4 -Compress
    $obsRes = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/dna/observe/run" -Headers $hdr -ContentType 'application/json' -Body $obsPayload
    Assert-Check 'Live coding_station owner observation accepted by DNA observer' `
        ($obsRes.accepted_owner_turns -ge 1) "accepted=$($obsRes.accepted_owner_turns) episodic=$($obsRes.episodic_recorded)"

    $profRes = Invoke-RestMethod -Method Get -Uri "$baseUrl/v1/memory/user/profile" -Headers $hdr
    Assert-Check 'Live UserProfile API (dna.redb) responds cleanly' ($null -ne $profRes.profile) "saved=$($profRes.saved)"

    $liveNotesPath = Join-Path $env:APPDATA 'ai.incord.watchman\notes.json'
    $hasSpamNote = $false
    if (Test-Path $liveNotesPath) {
        $rawNotes = Get-Content $liveNotesPath -Raw -ErrorAction SilentlyContinue
        if ($rawNotes -match 'We decided to launch Watchman Live v1 today') {
            $hasSpamNote = $true
        }
    }
    Assert-Check 'Live AppData notes.json has zero test-spam Uma Live notes' (-not $hasSpamNote) "path=$liveNotesPath"

    Write-Host "`n=== 10. Adaptive Tool-Record Optimization, Lossless Raw Blob & Token Gain ===" -ForegroundColor Cyan
    $sampleTestOut = ("   Compiling demo v0.1.0`nrunning 35 tests`n" + ((1..35 | ForEach-Object { "test demo::case_$_ ... ok" }) -join "`n") + "`ntest result: ok. 35 passed; 0 failed; 0 ignored;")
    $lastOpt = $null
    for ($k = 1; $k -le 5; $k++) {
        $optBody = @{
            task       = $oldProj
            session_id = "e2e-adaptive-$stamp"
            tool       = 'Bash'
            input      = @{ command = "cargo test --filter case_$k" }
            output     = ($sampleTestOut + "`nfinished in 0.${k}2s")
            is_error   = $false
        } | ConvertTo-Json -Depth 4 -Compress
        $lastOpt = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/watchman/optimize" -Headers $hdr -ContentType 'application/json' -Body $optBody
    }
    Assert-Check 'Adaptive tool optimizer promotes filter and compresses noisy test output' `
        ($lastOpt.ok -and $lastOpt.result.mode -eq 'filter' -and $lastOpt.result.savings_pct -ge 40.0) `
        "mode=$($lastOpt.result.mode) savings=$($lastOpt.result.savings_pct)% latency_us=$($lastOpt.result.latency_us)"

    $blobSha = $lastOpt.result.raw_blob_sha.Substring(0, 12)
    $blobRes = Invoke-RestMethod -Method Get -Uri "$baseUrl/v1/memory/watchman/blob/$blobSha" -Headers $hdr
    Assert-Check 'Lossless redacted raw blob retrieved by short SHA prefix' `
        ($blobRes.ok -and $blobRes.output -match 'test demo::case_35') `
        "sha=$blobSha raw_bytes=$($blobRes.meta.raw_bytes) zstd_bytes=$($blobRes.meta.compressed_bytes)"

    $gainRes = Invoke-RestMethod -Method Get -Uri "$baseUrl/v1/memory/watchman/gain?task=$([uri]::EscapeDataString($oldProj))&days=7" -Headers $hdr
    Assert-Check 'Adaptive per-tool token gain endpoint tracks saved tokens and active filters' `
        ($gainRes.ok -and $gainRes.gain.est_saved_tokens -gt 0 -and $gainRes.gain.active_filters -ge 1) `
        "saved=$($gainRes.gain.est_saved_tokens) active_filters=$($gainRes.gain.active_filters) tools=$($gainRes.gain.discovered_tools)"

    Write-Host "`n=== 11. Separate Worker Worktrees (.incord/worktrees) & Pre-Commit Verify ===" -ForegroundColor Cyan
    $wtRoot = Join-Path $oldProj '.incord\worktrees'
    New-Item -ItemType Directory -Force -Path $wtRoot | Out-Null
    $wt1 = Join-Path $wtRoot 'mc-orch-e2e-w1'
    $wt2 = Join-Path $wtRoot 'mc-orch-e2e-w2'
    $excludeFile = Join-Path $oldProj '.git\info\exclude'
    Add-Content -Path $excludeFile -Value "`n.incord/worktrees/`n"
    git -C $oldProj worktree add -q -b 'mc/orch-e2e-w1' $wt1 HEAD | Out-Null
    git -C $oldProj worktree add -q -b 'mc/orch-e2e-w2' $wt2 HEAD | Out-Null
    Assert-Check 'Separate worker worktrees created inside <project>/.incord/worktrees/' `
        ((Test-Path $wt1) -and (Test-Path $wt2) -and ($wt1 -ne $wt2)) "wt1=$wt1 wt2=$wt2"

    # Uncommitted edits inside each separate worker worktree (main stays clean).
    Set-Content -Path (Join-Path $wt1 'worker_clean.rs') -Value "/// Clean helper`npub fn ok_add(a: i32, b: i32) -> i32 { a + b }`n"
    $longFnBody = (1..115 | ForEach-Object { "    sum += $_;" }) -join "`n"
    Set-Content -Path (Join-Path $wt2 'worker_long.rs') -Value "/// Oversized fn`npub fn too_long() -> i32 {`n    let mut sum = 0;`n$longFnBody`n    sum`n}`n"
    $mainDirty = (git -C $oldProj status --porcelain | Out-String).Trim()
    Assert-Check 'Main checkout stays clean while separate workers edit inside .incord/worktrees/' `
        ([string]::IsNullOrWhiteSpace($mainDirty)) "main_status='$mainDirty'"

    $v1 = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/verify/worktree" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ cwd = $oldProj; worktree = $wt1; run_audit = $false; run_insi = $false } | ConvertTo-Json -Compress)
    Assert-Check 'Pre-commit verify/worktree passes on clean uncommitted worker 1 worktree' `
        ($v1.ok -and $v1.passed -and $v1.files_checked -ge 1) "passed=$($v1.passed) files=$($v1.files_checked)"

    $v2 = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/verify/worktree" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ cwd = $oldProj; worktree = $wt2; run_audit = $false; run_insi = $false } | ConvertTo-Json -Compress)
    Assert-Check 'Pre-commit verify/worktree catches static-auditor defect on uncommitted worker 2 worktree' `
        ($v2.ok -and $v2.files_checked -ge 1 -and $v2.static_violations.Count -ge 1) "files=$($v2.files_checked) violations=$($v2.static_violations.Count)"

    git -C $oldProj worktree remove --force $wt1 2>$null | Out-Null
    git -C $oldProj worktree remove --force $wt2 2>$null | Out-Null
    git -C $oldProj worktree prune 2>$null | Out-Null
}
finally {
    if ($newProjId) {
        try {
            # Clean up temporary E2E test projects from the live registry.
            Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/registry/projects/remove" -Headers $hdr -ContentType 'application/json' `
                -Body (@{ id = $newProjId; path = $newProj } | ConvertTo-Json -Compress) | Out-Null
        } catch {}
    }
    if ($oldProjId) {
        try {
            # Clean up temporary E2E test projects from the live registry.
            Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/registry/projects/remove" -Headers $hdr -ContentType 'application/json' `
                -Body (@{ id = $oldProjId; path = $oldProj } | ConvertTo-Json -Compress) | Out-Null
        } catch {}
    }
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpRoot
}

Write-Host "`n============================================================" -ForegroundColor Cyan
Write-Host ("FULL LIVE E2E SUMMARY: {0} passed, {1} failed" -f $passed, $failed) -ForegroundColor $(if ($failed -eq 0) { 'Green' } else { 'Red' })
if ($failed -gt 0) {
    foreach ($f in $failures) { Write-Host "  - $f" -ForegroundColor Red }
    exit 1
}

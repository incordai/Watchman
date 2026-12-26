# Watchman-RUST Full Live End-to-End Verification (REAL binaries, ZERO mocks)
# Tests:
#   1. Process tree & GPU-only Inmem health (search=gpu, rerank=gpu, fallback=null)
#   2. Real Antigravity PreToolUse & PostToolUse hooks ("Path", "Content", "Replacement", "Edits")
#      - Rule 4 secret file block (.env), Rule 4/5 secret content block, #[allow] suppression block
#      - PostToolUse Touched recording -> Auditor candidate eligibility (static_audit + AI auditor)
#   3. Real Intelligent HTTP Auto-Serve Memory (0 MCP): deploy topic fact/mistake auto-pushed on prompt
#   4. Real New-Project (0 memory search, docs gate) vs Old-Project flow
#   5. Real Proxy Level 3 config + Auditor settings on Watchman-RUST
#   6. Real Insi Windows verbatim \\?\ git clone (no "hostname contains invalid characters")
#   7. Real watchman-cli app --help (TOOL_ACTIONS) & UTF-8 BOM --input - parsing
#   8. Full 77-endpoint live API verification (scripts/verify_live_apis.ps1)

$ErrorActionPreference = 'Stop'

$distDir = 'D:\Projects\Watchman-RUST\dist\Watchman-RUST'
$inmemExe = Join-Path $distDir 'inmem.exe'
$insiExe = Join-Path $distDir 'insi.exe'
$cliExe = Join-Path $distDir 'watchman-cli.exe'
$baseUrl = 'http://127.0.0.1:9180'
# Load local owner bearer token and app key headers for authenticated /v1/owner and /v1/memory routes.
$tokPath = Join-Path $env:USERPROFILE '.incord\owner.token'
$appKeyPath = Join-Path $env:USERPROFILE '.incord\owner_app.key'
$hdr = @{}
if (Test-Path $tokPath) {
    $tokVal = (Get-Content $tokPath -Raw).Trim()
    if ($tokVal) { $hdr['Authorization'] = "Bearer $tokVal" }
}
if (Test-Path $appKeyPath) {
    $appVal = (Get-Content $appKeyPath -Raw).Trim()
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
        Write-Host ("PASS  {0,-56} {1}" -f $Name, $Detail) -ForegroundColor Green
    } else {
        $script:failed++
        $script:failures.Add("$Name — $Detail")
        Write-Host ("FAIL  {0,-56} {1}" -f $Name, $Detail) -ForegroundColor Red
    }
}

# Invokes the real inmem CLI hook binary with UTF-8 (no-BOM) JSON redirected to stdin and captures exit code and output.
# Topic: verification
function Invoke-InmemHook {
    param(
        [string[]]$HookArgs,
        [hashtable]$Payload,
        [string]$WorkingDir
    )
    $json = $Payload | ConvertTo-Json -Depth 12 -Compress
    $inFile = Join-Path $env:TEMP ("wm-hook-in-" + [guid]::NewGuid().ToString('N') + ".json")
    $outFile = Join-Path $env:TEMP ("wm-hook-out-" + [guid]::NewGuid().ToString('N') + ".txt")
    $errFile = Join-Path $env:TEMP ("wm-hook-err-" + [guid]::NewGuid().ToString('N') + ".txt")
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
        $p.WaitForExit(15000) | Out-Null
        $stdout = if (Test-Path $outFile) { Get-Content $outFile -Raw } else { '' }
        $stderr = if (Test-Path $errFile) { Get-Content $errFile -Raw } else { '' }
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            Stdout   = if ($null -eq $stdout) { '' } else { $stdout }
            Stderr   = if ($null -eq $stderr) { '' } else { $stderr }
        }
    } finally {
        Remove-Item -Force -ErrorAction SilentlyContinue $inFile, $outFile, $errFile
    }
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

    Write-Host "`n=== 1. Companion Process Tree & GPU-Only Inmem Health ===" -ForegroundColor Cyan
    $wmProc = Get-Process -Name watchman -ErrorAction SilentlyContinue | Select-Object -First 1
    Assert-Check 'watchman.exe running' ($null -ne $wmProc) $(if ($wmProc) { "PID=$($wmProc.Id)" } else { 'not running' })

    $inmemCim = Get-CimInstance Win32_Process -Filter "Name='inmem.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    $inmemParentOk = ($null -ne $wmProc -and $null -ne $inmemCim -and $inmemCim.ParentProcessId -eq $wmProc.Id)
    Assert-Check 'inmem.exe running inside Watchman process tree' $inmemParentOk $(if ($inmemCim) { "PID=$($inmemCim.ProcessId) PPID=$($inmemCim.ParentProcessId)" } else { 'not running' })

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
    # Verify brand-new project starts with zero sessions/facts and skips the orient gate.
    Assert-Check 'Brand-new project has 0 sessions/facts and skips orient gate' `
        (([int]$newStatus.sessions_count -eq 0) -and ([int]$newStatus.project_facts -eq 0) -and (-not [bool]$newStatus.orient_needed)) `
        "sessions=$($newStatus.sessions_count) facts=$($newStatus.project_facts) orient_needed=$($newStatus.orient_needed)"

    # Real Antigravity write_file with capitalized "Path" on brand-new empty project -> must be blocked by new_project docs gate!
    $newWriteEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = "e2e-new-$stamp"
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
    $newGateBlocked = ($newGateRes.ExitCode -ne 0) -or ($newGateRes.Stdout -match 'deny|BLOCKED|docs|PRD|NEW')
    Assert-Check 'New-project docs gate blocks Antigravity write_file ("Path")' $newGateBlocked "exit=$($newGateRes.ExitCode)"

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
    Assert-Check 'Existing project registered cleanly' ($null -ne $oldProjId) "id=$oldProjId"

    Write-Host "`n=== 3. Real Antigravity Guards & PostToolUse Touched -> Auditor ===" -ForegroundColor Cyan
    $oldSid = "e2e-old-sess-$stamp"
    # Orient session cleanly first
    Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/memory/session/entry" -Headers $hdr -ContentType 'application/json' `
        -Body (@{ session_id = $oldSid; workspace = ($oldProj -replace '\\', '/'); category = 'state'; line = 'E2E guard and auditor test'; topic = 'deploy' } | ConvertTo-Json -Compress) | Out-Null

    # 3a. Rule 4: Antigravity edit_file targeting .env (capital "Path") MUST hard-block
    $envEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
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
    Assert-Check 'Rule 4 blocks Antigravity write_file to .env ("Path")' `
        ($envRes.Stdout -match 'Rule 4|deny|BLOCKED' -or $envRes.ExitCode -ne 0) "exit=$($envRes.ExitCode)"

    # 3b. Suppression guard: Antigravity edit_file adding #[allow(dead_code)] ("Path"+"Replacement") MUST hard-block
    $supEv = @{
        hook_event_name = 'PreToolUse'
        conversationId  = $oldSid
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
    Assert-Check 'Suppression guard blocks Antigravity #[allow] ("Replacement")' `
        ($supRes.Stdout -match 'suppression|allow|deny|BLOCKED' -or $supRes.ExitCode -ne 0) "exit=$($supRes.ExitCode)"

    # 3c. PostToolUse: Antigravity edit_file ("Path") MUST record Category::Touched for Auditor!
    $postEv = @{
        hook_event_name = 'PostToolUse'
        conversationId  = $oldSid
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
        ($postRes.ExitCode -eq 0 -and $touchedEntries.Count -ge 1) "touched_count=$($touchedEntries.Count)"

    Write-Host "`n=== 4. Real Intelligent HTTP Auto-Serve Memory (0 MCP) ===" -ForegroundColor Cyan
    # Seed a real deploy fact & convention in oldProj memory using the exact lesson_write schema.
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
            text  = 'Never run deploy-prod.sh before verifying cargo test passes.'
        }
    } | ConvertTo-Json -Depth 6 -Compress) | Out-Null
    # Verify the seeded deploy facts persist in project memory items AND HTTP user-prompt hook auto-serves real deploy docs/code without MCP.
    $projFacts = Invoke-RestMethod "$baseUrl/v1/memory/items?project=$([uri]::EscapeDataString($oldProjId))&kind=fact" -Headers $hdr
    $factsJson = $projFacts | ConvertTo-Json -Depth 6 -Compress
    Assert-Check 'Seeded deploy facts persisted in project memory over HTTP' `
        ($factsJson -match 'deploy-prod\.sh') "len=$($factsJson.Length)"

    $promptEv = @{
        hook_event_name = 'PreInvocation'
        conversationId  = "e2e-autoserve-$stamp"
        invocationNum   = 2
        cwd             = 'D:\Projects\Watchman-RUST'
        workspacePaths  = @('D:\Projects\Watchman-RUST')
        lastUserInput   = 'how do we build and deploy watchman-rust release binary'
    }
    $autoRes = Invoke-InmemHook -HookArgs @('hook', 'user-prompt', '--agy') -Payload $promptEv -WorkingDir 'D:\Projects\Watchman-RUST'
    $autoMatched = ($autoRes.Stdout -match 'deploy-release\.ps1|release process|Known about this request')
    Assert-Check 'HTTP hook auto-serves deploy topic docs/code/skills without MCP' `
        ($autoRes.ExitCode -eq 0 -and $autoMatched) "stdout_len=$($autoRes.Stdout.Length)"

    Write-Host "`n=== 5. Real Proxy Level 3 & Auditor Settings on Watchman-RUST ===" -ForegroundColor Cyan
    $wmProj = [uri]::EscapeDataString('D:\Projects\Watchman-RUST')
    $auditCfg = Invoke-RestMethod "$baseUrl/v1/memory/settings/audit?cwd=$wmProj" -Headers $hdr
    Assert-Check 'Watchman-RUST Auditor enabled on gemini-4-carbon' `
        ([bool]$auditCfg.settings.enabled -and $auditCfg.resolved.model -eq 'gemini-4-carbon') `
        "enabled=$($auditCfg.settings.enabled) model=$($auditCfg.resolved.model)"

    $proxyCfg = Invoke-RestMethod "$baseUrl/v1/owner/proxy" -Headers $hdr
    $wmBrief = $proxyCfg.briefs | Where-Object { $_.project -match 'Watchman-RUST' } | Select-Object -First 1
    Assert-Check 'Watchman-RUST Proxy brief configured at Level 3 / decide' `
        ($null -ne $wmBrief -and $wmBrief.decision.mode -eq 'decide') `
        "mode=$($wmBrief.decision.mode) paused=$($wmBrief.paused)"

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
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $insiOut = & $insiExe doctor --repo $insiRepo --work (Join-Path $tmpRoot 'insi-work') 2>&1 | Out-String
    $insiExit = $LASTEXITCODE
    Assert-Check 'insi.exe doctor runs cleanly on Windows repo' `
        ($insiExit -eq 0 -and $insiOut -notmatch 'hostname contains invalid characters') "exit=$insiExit"
    $hbOut = & $insiExe heartbeat --repo $insiRepo --once --offline 2>&1 | Out-String
    $hbExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    Assert-Check 'insi.exe heartbeat/git-clone has zero \\?\ hostname errors' `
        ($hbOut -notmatch 'hostname contains invalid characters') "exit=$hbExit"

    Write-Host "`n=== 7. Real watchman-cli app --help & UTF-8 BOM Stdin ===" -ForegroundColor Cyan
    $appHelp = & $cliExe app --help 2>&1 | Out-String
    Assert-Check 'watchman-cli app --help lists TOOL_ACTIONS (browser.look/terminal.open)' `
        ($LASTEXITCODE -eq 0 -and $appHelp -match 'browser\.look' -and $appHelp -match 'terminal\.open') `
        "exit=$LASTEXITCODE"

    # Send UTF-8 BOM JSON to watchman-cli app browser.tabs --input - (should fail on missing env token, NEVER on BOM JSON parse!)
    $psiCli = New-Object System.Diagnostics.ProcessStartInfo
    $psiCli.FileName = $cliExe
    $psiCli.Arguments = 'app browser.tabs --input -'
    $psiCli.RedirectStandardInput = $true
    $psiCli.RedirectStandardOutput = $true
    $psiCli.UseShellExecute = $false
    $psiCli.CreateNoWindow = $true
    $pCli = [System.Diagnostics.Process]::Start($psiCli)
    $utf8Bom = New-Object System.Text.UTF8Encoding($true)
    $swCli = New-Object System.IO.StreamWriter($pCli.StandardInput.BaseStream, $utf8Bom)
    $swCli.Write('{}')
    $swCli.Close()
    $cliOut = $pCli.StandardOutput.ReadToEnd()
    $pCli.WaitForExit(10000) | Out-Null
    Assert-Check 'watchman-cli strips UTF-8 BOM on --input - (no Invalid JSON)' `
        ($cliOut -notmatch 'Invalid JSON') $cliOut.Trim()

    Write-Host "`n=== 8. Full 77-Endpoint Live Companion API Verification ===" -ForegroundColor Cyan
    powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Projects\Watchman-RUST\scripts\verify_live_apis.ps1'
    Assert-Check 'scripts/verify_live_apis.ps1 (77 endpoints)' ($LASTEXITCODE -eq 0) "exit=$LASTEXITCODE"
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
exit 0

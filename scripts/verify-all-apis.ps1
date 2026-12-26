param(
    [string]$BinDir = "D:\Projects\Watchman-RUST\dist\Watchman-RUST",
    [string]$ProjectCwd = "D:\Projects\Watchman-RUST"
)

$ErrorActionPreference = "Continue"

function Get-OwnerToken {
    $incordDir = Join-Path $env:USERPROFILE ".incord"
    $tokFile = Join-Path $incordDir "owner.token"
    if (Test-Path $tokFile) {
        $t = (Get-Content -Raw $tokFile).Trim()
        if ($t) { return $t }
    }
    $cfg = Join-Path $incordDir "memory-config.toml"
    if (Test-Path $cfg) {
        $m = Select-String -Path $cfg -Pattern '^\s*owner_token\s*=\s*"([^"]+)"' | Select-Object -First 1
        if ($m) { return $m.Matches[0].Groups[1].Value }
    }
    return $null
}

function Test-PortUp([int]$Port) {
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $ar = $tcp.BeginConnect("127.0.0.1", $Port, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(300, $false)
        if ($ok -and $tcp.Connected) { $tcp.EndConnect($ar); $tcp.Close(); return $true }
        $tcp.Close()
        return $false
    } catch { return $false }
}

function Ensure-Service([string]$Name, [int]$Port, [string]$ExeName, [string[]]$ArgsList, [hashtable]$ExtraEnv = @{}) {
    if (Test-PortUp $Port) {
        Write-Host ("  [LIVE] {0,-10} already listening on :{1}" -f $Name, $Port) -ForegroundColor Green
        return $true
    }
    $exe = Join-Path $BinDir $ExeName
    if (-not (Test-Path $exe)) {
        Write-Host ("  [MISS] {0,-10} binary not found at {1}" -f $Name, $exe) -ForegroundColor Red
        return $false
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = ($ArgsList -join " ")
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    foreach ($k in $ExtraEnv.Keys) {
        $psi.EnvironmentVariables[$k] = [string]$ExtraEnv[$k]
    }
    [System.Diagnostics.Process]::Start($psi) | Out-Null
    for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-PortUp $Port) {
            Write-Host ("  [BOOT] {0,-10} started & listening on :{1}" -f $Name, $Port) -ForegroundColor Green
            return $true
        }
    }
    Write-Host ("  [FAIL] {0,-10} did not bind :{1} in time" -f $Name, $Port) -ForegroundColor Red
    return $false
}

Write-Host "=== 1. Starting & Verifying All Bundled Backend Services ===" -ForegroundColor Cyan
$incordHome = Join-Path $env:USERPROFILE ".incord"
New-Item -ItemType Directory -Force -Path $incordHome | Out-Null

$sInmem = Ensure-Service "inmem" 9180 "inmem.exe" @("serve") @{
    MEMORY_BIND = "127.0.0.1:9180"
    MEMORY_SERVICE_BIND = "0.0.0.0:9180"
    MEMORY_SUPERVISED = "1"
    MEMORY_MODEL_DIR = (Join-Path $incordHome "models\incord-rag")
    MEMORY_LOG_PATH = (Join-Path $incordHome "inmem.log")
}
$sBrowse = Ensure-Service "inbrowse" 9187 "web-reader.exe" @("--stealth", "api", "--host", "127.0.0.1", "--port", "9187") @{}
$sAgent = Ensure-Service "inagent" 9186 "inagent.exe" @("serve", "--addr", "127.0.0.1:9186", "--inmem", "http://127.0.0.1:9180") @{
    INBROWSE_API_ORIGIN = "http://127.0.0.1:9187"
    WATCHMAN_WEB_READER_BIN = (Join-Path $BinDir "web-reader.exe")
    WATCHMAN_APP_DATA_DIR = (Join-Path $env:LOCALAPPDATA "Watchman")
}
$sIncu = Ensure-Service "incu" 9189 "incu.exe" @("http", "--addr", "127.0.0.1:9189") @{}
$sInsi = Ensure-Service "insi" 9185 "insi.exe" @("errors", "serve", "--addr", "127.0.0.1:9185") @{}
$sMail = Ensure-Service "mailpit" 8025 "mailpit.exe" @("--listen", "127.0.0.1:8025", "--smtp", "127.0.0.1:1025") @{}

Write-Host "`n=== 2. Probing Every Live Backend API Endpoint ===" -ForegroundColor Cyan
$tok = Get-OwnerToken
$headers = @{}
if ($tok) { $headers["Authorization"] = "Bearer $tok" }

# Auto-detect first registered project in inmem so project-scoped endpoints test a real project
$hasRegisteredProject = $false
try {
    $regResp = Invoke-WebRequest -Uri "http://127.0.0.1:9180/v1/memory/registry/projects" -Headers $headers -TimeoutSec 5 -UseBasicParsing
    $regJson = $regResp.Content | ConvertFrom-Json
    $firstProj = $regJson.projects | Select-Object -First 1
    if ($firstProj -and $firstProj.path) {
        $ProjectCwd = $firstProj.path
        $hasRegisteredProject = $true
    }
} catch {}

$encCwd = [System.Uri]::EscapeDataString($ProjectCwd)
$today = (Get-Date).ToString("yyyy-MM-dd")

$Checks = @(
    @{ Svc="inmem";    Name="Health";               Method="GET";  Url="http://127.0.0.1:9180/v1/memory/health" },
    @{ Svc="inmem";    Name="Sync Status";          Method="GET";  Url="http://127.0.0.1:9180/v1/memory/sync-status" },
    @{ Svc="inmem";    Name="Registry Projects";    Method="GET";  Url="http://127.0.0.1:9180/v1/memory/registry/projects" },
    @{ Svc="inmem";    Name="Registry Spaces";      Method="GET";  Url="http://127.0.0.1:9180/v1/memory/registry/spaces" },
    @{ Svc="inmem";    Name="Agents & Models";      Method="GET";  Url="http://127.0.0.1:9180/v1/memory/agents" },
    @{ Svc="inmem";    Name="Providers";            Method="GET";  Url="http://127.0.0.1:9180/v1/memory/providers" },
    @{ Svc="inmem";    Name="API Pool";             Method="GET";  Url="http://127.0.0.1:9180/v1/memory/agents/api-pool" },
    @{ Svc="inmem";    Name="Sessions List";        Method="GET";  Url="http://127.0.0.1:9180/v1/memory/sessions?cwd=$encCwd&limit=5" },
    @{ Svc="inmem";    Name="Topics";               Method="GET";  Url="http://127.0.0.1:9180/v1/memory/topics?cwd=$encCwd&kind=subject&limit=10"; NeedsProj=$true },
    @{ Svc="inmem";    Name="Station RAM Intake";   Method="GET";  Url="http://127.0.0.1:9180/v1/memory/intake/state" },
    @{ Svc="inmem";    Name="Agent Peers";          Method="GET";  Url="http://127.0.0.1:9180/v1/agents/peers" },
    @{ Svc="inmem";    Name="AI KB Status";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/dna/ai/kb/status" },
    @{ Svc="inmem";    Name="AI KB Query";          Method="POST"; Url="http://127.0.0.1:9180/v1/memory/dna/ai/kb/query"; Body='{"message":"how should you respond concisely","top_k":3,"use_haru":true,"live_chat":true}' },
    @{ Svc="inmem";    Name="Graph Export";         Method="POST"; Url="http://127.0.0.1:9180/v1/memory/graph/export"; Body='{"max_nodes":100}' },
    @{ Svc="inmem";    Name="Tasks Blackboard";     Method="GET";  Url="http://127.0.0.1:9180/v1/memory/tasks?cwd=$encCwd" },
    @{ Svc="inmem";    Name="Rules Manage";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/rules/manage" },
    @{ Svc="inmem";    Name="Skills";               Method="GET";  Url="http://127.0.0.1:9180/v1/memory/skills?cwd=$encCwd" },
    @{ Svc="inmem";    Name="Guards Enforcement";   Method="GET";  Url="http://127.0.0.1:9180/v1/memory/enforcement" },
    @{ Svc="inmem";    Name="Proxy Authority";      Method="GET";  Url="http://127.0.0.1:9180/v1/owner/proxy/authority?project=$encCwd" },
    @{ Svc="inmem";    Name="Owner Feed";           Method="GET";  Url="http://127.0.0.1:9180/v1/owner/feed" },
    @{ Svc="inmem";    Name="Owner Pending";        Method="GET";  Url="http://127.0.0.1:9180/v1/owner/pending" },
    @{ Svc="inmem";    Name="Audit Findings";       Method="GET";  Url="http://127.0.0.1:9180/v1/memory/audit/findings?cwd=$encCwd" },
    @{ Svc="inmem";    Name="Audit Settings";       Method="GET";  Url="http://127.0.0.1:9180/v1/memory/settings/audit?cwd=$encCwd" },
    @{ Svc="inmem";    Name="Background Jobs";      Method="GET";  Url="http://127.0.0.1:9180/v1/memory/settings/jobs" },
    @{ Svc="inmem";    Name="Orch Runs";            Method="GET";  Url="http://127.0.0.1:9180/v1/orch/runs?cwd=$encCwd"; NeedsProj=$true },
    @{ Svc="inmem";    Name="Orch Model Table";     Method="GET";  Url="http://127.0.0.1:9180/v1/orch/models" },
    @{ Svc="inmem";    Name="Orch Plan Context";    Method="POST"; Url="http://127.0.0.1:9180/v1/orch/plan/context"; Body="{`"cwd`":`"$($ProjectCwd -replace '\\','\\')`",`"request`":`"check architecture`"}"; NeedsProj=$true },
    @{ Svc="inmem";    Name="Live Agents";          Method="GET";  Url="http://127.0.0.1:9180/v1/agents/live" },
    @{ Svc="inmem";    Name="User Profile";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/user/profile" },
    @{ Svc="inmem";    Name="DNA Snapshot";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/dna/snapshot" },
    @{ Svc="inmem";    Name="DNA Watch Alerts";     Method="GET";  Url="http://127.0.0.1:9180/v1/memory/dna/watch/alerts?limit=10" },
    @{ Svc="inmem";    Name="Assistant Settings";   Method="GET";  Url="http://127.0.0.1:9180/v1/memory/assistant/settings" },
    @{ Svc="inmem";    Name="Privacy Settings";     Method="GET";  Url="http://127.0.0.1:9180/v1/memory/privacy/settings" },
    @{ Svc="inmem";    Name="Voice Models";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/models/status" },
    @{ Svc="inmem";    Name="STT Status";           Method="GET";  Url="http://127.0.0.1:9180/v1/memory/stt/status" },
    @{ Svc="inmem";    Name="TTS Status";           Method="GET";  Url="http://127.0.0.1:9180/v1/memory/tts/status" },
    @{ Svc="inmem";    Name="Local LLM Status";     Method="GET";  Url="http://127.0.0.1:9180/v1/memory/llm/status" },
    @{ Svc="inmem";    Name="Research Categories";  Method="GET";  Url="http://127.0.0.1:9180/v1/memory/research/categories" },
    @{ Svc="inmem";    Name="Research Settings";    Method="GET";  Url="http://127.0.0.1:9180/v1/memory/research/settings" },
    @{ Svc="inmem";    Name="Research Keys";        Method="GET";  Url="http://127.0.0.1:9180/v1/memory/research/keys" },
    @{ Svc="inmem";    Name="Research Context";     Method="POST"; Url="http://127.0.0.1:9180/v1/memory/research/context"; Body='{"query":"bitcoin price","category":"auto","window":"24h","limit":3,"budget_ms":6000}' },
    @{ Svc="inmem";    Name="Studio Models";        Method="GET";  Url="http://127.0.0.1:9180/v1/memory/studio/models" },
    @{ Svc="inmem";    Name="Teams List";           Method="GET";  Url="http://127.0.0.1:9180/v1/memory/teams" },
    @{ Svc="inmem";    Name="WAG Identity";         Method="GET";  Url="http://127.0.0.1:9180/v1/memory/wag/status" },
    @{ Svc="inmem";    Name="Link Status";          Method="GET";  Url="http://127.0.0.1:9180/v1/link/status" },
    @{ Svc="inmem";    Name="Watchman Tasks";       Method="GET";  Url="http://127.0.0.1:9180/v1/memory/watchman/tasks" },
    @{ Svc="inagent";  Name="Health";               Method="GET";  Url="http://127.0.0.1:9186/health" },
    @{ Svc="inagent";  Name="Daily Feed";           Method="GET";  Url="http://127.0.0.1:9186/v1/personal/feed?date=$today" },
    @{ Svc="inagent";  Name="Live Context";         Method="GET";  Url="http://127.0.0.1:9186/v1/personal/context/live" },
    @{ Svc="inagent";  Name="Social Growth";        Method="GET";  Url="http://127.0.0.1:9186/v1/personal/social/growth" },
    @{ Svc="inagent";  Name="Social Schedule";      Method="GET";  Url="http://127.0.0.1:9186/v1/personal/social/schedule" },
    @{ Svc="inagent";  Name="Connectors Perms";     Method="GET";  Url="http://127.0.0.1:9186/v1/personal/connectors/permissions" },
    @{ Svc="inagent";  Name="Classify Turn";        Method="POST"; Url="http://127.0.0.1:9186/v1/personal/classify"; Body='{"text":"Check latest market news"}' },
    @{ Svc="inbrowse"; Name="Health";               Method="GET";  Url="http://127.0.0.1:9187/health" },
    @{ Svc="incu";     Name="Health";               Method="GET";  Url="http://127.0.0.1:9189/v1/health" },
    @{ Svc="incu";     Name="40-Tool Catalog";      Method="GET";  Url="http://127.0.0.1:9189/v1/tools" },
    @{ Svc="incu";     Name="Live Tool Call";       Method="POST"; Url="http://127.0.0.1:9189/v1/call"; Body='{"name":"screen_info","arguments":{}}' },
    @{ Svc="insi";     Name="Errors Health";        Method="GET";  Url="http://127.0.0.1:9185/v1/health" },
    @{ Svc="insi";     Name="Errors List";          Method="GET";  Url="http://127.0.0.1:9185/v1/errors" },
    @{ Svc="mailpit";  Name="Mailpit Info";         Method="GET";  Url="http://127.0.0.1:8025/api/v1/info" }
)

$Pass = 0
$Fail = 0
foreach ($c in $Checks) {
    if ($c.NeedsProj -and -not $hasRegisteredProject) {
        Write-Host ("  [SKIP    ] {0,-8} {1,-22} (no project registered yet)" -f $c.Svc, $c.Name) -ForegroundColor Yellow
        continue
    }
    try {
        $params = @{
            Uri = $c.Url
            Method = $c.Method
            Headers = $headers
            TimeoutSec = 18
            UseBasicParsing = $true
        }
        if ($c.Body) {
            $params["Body"] = $c.Body
            $params["ContentType"] = "application/json"
        }
        $resp = Invoke-WebRequest @params
        $code = [int]$resp.StatusCode
        $Pass++
        Write-Host ("  [PASS {0}] {1,-8} {2,-22} ({3} bytes)" -f $code, $c.Svc, $c.Name, $resp.Content.Length) -ForegroundColor Green
    } catch {
        $status = 0
        $msg = $_.Exception.Message
        if ($_.Exception.Response) {
            $status = [int]$_.Exception.Response.StatusCode
        }
        $Fail++
        Write-Host ("  [FAIL {0}] {1,-8} {2,-22} {3}" -f $status, $c.Svc, $c.Name, $msg) -ForegroundColor Red
    }
}

Write-Host ("`nSummary: {0} passed, {1} failed out of {2} live API checks." -f $Pass, $Fail, $Checks.Count) -ForegroundColor Cyan
if ($Fail -gt 0) { exit 2 }

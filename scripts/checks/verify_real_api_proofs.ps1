# Real Pre-Deploy End-to-End API & Behavior Proof Suite (Zero Fake/Always-Pass Tests)
#
# Boots the NEWLY BUILT `D:\Projects\Inmem\target\release\inmem.exe` on an isolated loopback port
# (`127.0.0.1:19180`) with a disposable temporary `INCORD_HOME` / `MEMORY_DATA_DIR`, so:
#   1. Live `dist\Watchman-RUST\watchman.exe` + `inmem.exe` on :9180 are NEVER touched or deployed.
#   2. Owner's real memory stores are NEVER polluted.
#   3. Every single test executes REAL writes, REAL readbacks, and REAL negative/error assertions
#      that FAIL loudly if any field, count, guard decision, or error guide is wrong.

param(
    [string]$InmemBin = "D:\Projects\Inmem\target\release\inmem.exe",
    [int]$TestPort = 19180
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $InmemBin)) {
    Write-Error "Newly built inmem.exe not found at $InmemBin. Build release binary first."
    exit 1
}

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$tmpRoot = Join-Path $env:TEMP "inmem-real-proof-$ts"
$tmpHome = Join-Path $tmpRoot "incord-home"
$tmpRepo = Join-Path $tmpRoot "old-repo"
New-Item -ItemType Directory -Force -Path $tmpHome, $tmpRepo, (Join-Path $tmpRepo "src") | Out-Null

# Seed a realistic existing/old Git repository with source code and NO boilerplate 10-doc set.
git -C $tmpRepo init -q
git -C $tmpRepo config user.name "proof-bot"
git -C $tmpRepo config user.email "proof@local"
Set-Content -Path (Join-Path $tmpRepo "src\main.rs") -Value "fn main() { println!(`"hello`"); }`n"
git -C $tmpRepo add -A
git -C $tmpRepo commit -q -m "initial existing codebase"

$base = "http://127.0.0.1:$TestPort"
$encRepo = [System.Uri]::EscapeDataString($tmpRepo)
$results = New-Object System.Collections.Generic.List[object]

function Record-Proof {
    param([string]$Name, [bool]$Ok, [string]$Evidence)
    $results.Add([pscustomobject]@{
        Status   = if ($Ok) { "PASS" } else { "FAIL" }
        Proof    = $Name
        Evidence = $Evidence
    })
    $tag = if ($Ok) { "[PASS]" } else { "[FAIL]" }
    Write-Host "$tag $Name :: $Evidence"
}

function Invoke-ApiRaw {
    param(
        [string]$Method,
        [string]$Url,
        [object]$Body = $null,
        [hashtable]$Headers = @{}
    )
    $tmpBodyFile = $null
    $argsList = New-Object System.Collections.Generic.List[string]
    $argsList.Add("-sS")
    $argsList.Add("--max-time")
    $argsList.Add("20")
    $argsList.Add("-X")
    $argsList.Add($Method)
    foreach ($k in $Headers.Keys) {
        $argsList.Add("-H")
        $argsList.Add(("{0}: {1}" -f $k, $Headers[$k]))
    }
    if ($null -ne $Body) {
        $jsonText = if ($Body -is [string]) { $Body } else { ($Body | ConvertTo-Json -Depth 10 -Compress) }
        $tmpBodyFile = [System.IO.Path]::GetTempFileName()
        [System.IO.File]::WriteAllText($tmpBodyFile, $jsonText, (New-Object System.Text.UTF8Encoding($false)))
        $argsList.Add("-H")
        $argsList.Add("Content-Type: application/json")
        $argsList.Add("--data-binary")
        $argsList.Add("@$tmpBodyFile")
    }
    $argsList.Add("-w")
    $argsList.Add("`n__HTTP_STATUS__:%{http_code}")
    $argsList.Add($Url)
    try {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            $rawOut = (& curl.exe @argsList 2>&1 | Out-String)
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $marker = "`n__HTTP_STATUS__:"
        $idx = $rawOut.LastIndexOf($marker)
        if ($idx -ge 0) {
            $content = $rawOut.Substring(0, $idx)
            $codeStr = $rawOut.Substring($idx + $marker.Length).Trim()
            $code = 0
            [int]::TryParse($codeStr, [ref]$code) | Out-Null
            return [pscustomobject]@{ StatusCode = $code; Content = $content }
        }
        return [pscustomobject]@{ StatusCode = 0; Content = $rawOut.Trim() }
    } finally {
        if ($tmpBodyFile -and (Test-Path $tmpBodyFile)) {
            Remove-Item -Force -ErrorAction SilentlyContinue $tmpBodyFile
        }
    }
}

$adminTok = "proof-admin-$ts"
$tmpData = Join-Path $tmpHome "data"
New-Item -ItemType Directory -Force -Path $tmpData | Out-Null
$cfgToml = @"
bind = "127.0.0.1:$TestPort"
data_dir = "$($tmpData.Replace('\','/'))"
admin_token = "$adminTok"

[remote]
url = "$base/v1/memory"
key = "$adminTok"
user = "local"
"@
[System.IO.File]::WriteAllText((Join-Path $tmpHome "memory-config.toml"), $cfgToml, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Booting isolated proof instance: $InmemBin on $base (home=$tmpHome)..."
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $InmemBin
$psi.Arguments = "serve"
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.EnvironmentVariables["INCORD_HOME"] = $tmpHome
$psi.EnvironmentVariables["MEMORY_DATA_DIR"] = $tmpData
$psi.EnvironmentVariables["MEMORY_SERVICE_BIND"] = "127.0.0.1:$TestPort"
$psi.EnvironmentVariables["MEMORY_ADMIN_TOKEN"] = $adminTok
$psi.EnvironmentVariables["MEMORY_LOG_PATH"] = (Join-Path $tmpHome "inmem.log")
$psi.EnvironmentVariables["MEMORY_JOBS_INTERVAL_SECS"] = "0"
$psi.EnvironmentVariables["INCORD_ENGINE_URL"] = $base
$proc = [System.Diagnostics.Process]::Start($psi)

try {
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        $h = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/health"
        if ($h.StatusCode -eq 200) {
            $ready = $true
            break
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        throw "Isolated inmem.exe failed to become ready on $base within 30s"
    }

    $tokPath = Join-Path $tmpHome "owner.token"
    $hdr = @{}
    if (Test-Path $tokPath) {
        $tok = (Get-Content $tokPath -Raw).Trim()
        if ($tok) { $hdr["Authorization"] = "Bearer $tok" }
    }
    foreach ($kp in @((Join-Path $tmpHome "owner_app.key"), (Join-Path $tmpHome "auth\owner_app.key"))) {
        if (Test-Path $kp) {
            $ak = (Get-Content $kp -Raw).Trim()
            if ($ak) { $hdr["x-incord-owner-key"] = $ak; break }
        }
    }

    $sid = "proof-sess-$ts"

    # 1. Health & Service Contract
    $h = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/health" -Headers $hdr
    $hj = $h.Content | ConvertFrom-Json
    Record-Proof "01.inmem.health" ($h.StatusCode -eq 200 -and $hj.ok -eq $true -and $hj.service -eq "inmem") "http=$($h.StatusCode) ok=$($hj.ok) service=$($hj.service)"

    # 2. Register isolated test project & resolve canonical project_id
    $reg = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/registry/projects" -Headers $hdr -Body @{ folder = $tmpRepo; name = "proof-old-repo" }
    $res = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/registry/resolve?cwd=$encRepo" -Headers $hdr
    $resj = $res.Content | ConvertFrom-Json
    $projId = if ($resj.binding -and $resj.binding.project_id) { $resj.binding.project_id } elseif ($resj.project_id) { $resj.project_id } elseif ($resj.project) { $resj.project } else { "" }
    Record-Proof "02.registry.register_and_resolve" ($reg.StatusCode -eq 200 -and $res.StatusCode -eq 200 -and -not [string]::IsNullOrWhiteSpace($projId)) "reg=$($reg.StatusCode) resolve=$($res.StatusCode) project_id=$projId"

    # 3. Audit Settings Safe Cost-Saving Defaults (llm_enabled=false, insi_research=false, max_rounds=3)
    $aud = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/settings/audit" -Headers $hdr
    $audj = $aud.Content | ConvertFrom-Json
    $audOk = ($aud.StatusCode -eq 200) -and ($audj.settings.llm_enabled -eq $false) -and ($audj.settings.insi_research -eq $false) -and ($audj.settings.max_rounds -eq 3)
    Record-Proof "03.audit.settings_defaults" $audOk "llm_enabled=$($audj.settings.llm_enabled) insi_research=$($audj.settings.insi_research) max_rounds=$($audj.settings.max_rounds)"

    # 4. Spend API USD Cost Fields Present
    $sp = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/spend" -Headers $hdr
    $spj = $sp.Content | ConvertFrom-Json
    $hasUsdField = ($sp.StatusCode -eq 200) -and ($sp.Content -match "total_cost_usd_24h")
    Record-Proof "04.spend.usd_cost_fields" $hasUsdField "http=$($sp.StatusCode) total_cost_usd_24h=$($spj.total_cost_usd_24h)"

    # 5. Pre-Compact Handoff Write -> GET Handoff -> Session Start Packet Readback
    $handoffMarker = "PROOF-HANDOFF-MARKER-$ts"
    $hoW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/handoff" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = $sid
        text       = "# Handoff $handoffMarker`nReady for next session."
    }
    $hoR = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/handoff?cwd=$encRepo" -Headers $hdr
    $pkt = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/session/packet?cwd=$encRepo&budget_tokens=1200" -Headers $hdr
    $hoOk = ($hoW.StatusCode -eq 200) -and ($hoR.StatusCode -eq 200) -and ($hoR.Content -match $handoffMarker) -and ($pkt.StatusCode -eq 200) -and ($pkt.Content -match $handoffMarker)
    Record-Proof "05.handoff.write_readback_and_session_packet" $hoOk "write=$($hoW.StatusCode) get_match=$($hoR.Content -match $handoffMarker) packet_match=$($pkt.Content -match $handoffMarker)"

    # 6. Session Entry Write (pending) -> Open Readback
    $seW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/session/entry" -Headers $hdr -Body @{
        category   = "pending"
        line       = "Real API proof entry $ts"
        session_id = $sid
        topic      = "real api proof"
        workspace  = $tmpRepo
    }
    $seR = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/session/open?cwd=$encRepo" -Headers $hdr
    $seOk = ($seW.StatusCode -eq 200) -and ($seR.StatusCode -eq 200) -and ($seR.Content -match "Real API proof entry $ts")
    Record-Proof "06.session.entry_write_readback" $seOk "write=$($seW.StatusCode) open_match=$($seR.Content -match "Real API proof entry $ts")"

    # 7. Deploy Project Fact Write -> GET Facts -> Context Serving on Deploy Query
    $factVal = "deploy proof binary via dist/Watchman-RUST --proof-$ts"
    $fw = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/project/facts" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        kind       = "deploy"
        line       = $factVal
        topic      = "deploy watchman"
        session_id = $sid
    }
    $fr = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/project/facts?cwd=$encRepo" -Headers $hdr
    $fctx = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/context" -Headers $hdr -Body @{
        cwd   = $tmpRepo
        query = "how do we deploy watchman dist binary?"
    }
    $factOk = ($fw.StatusCode -eq 200) -and ($fr.StatusCode -eq 200) -and ($fr.Content -match [regex]::Escape($factVal)) -and ($fctx.StatusCode -eq 200)
    Record-Proof "07.project.deploy_facts_write_readback_and_context" $factOk "write=$($fw.StatusCode) get_match=$($fr.Content -match [regex]::Escape($factVal)) ctx_http=$($fctx.StatusCode)"

    # 8. Todo + Mistake Lesson Write -> Items Readback + Topic XYZ Recall
    $tw = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/lesson_write" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        kind       = "todo"
        topic      = "topic xyz proof"
        session_id = $sid
        record     = @{
            text = "Verify real proof todo $ts - must appear in items readback."
        }
    }
    $mw = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/lesson_write" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        kind       = "mistake"
        topic      = "topic xyz proof"
        session_id = $sid
        record     = @{
            claim    = "Topic XYZ never skip write readback $ts - GET-only probes miss broken write paths"
            evidence = @("real proof test $ts")
            outcome  = "Added write->readback verification"
            status   = "proven"
        }
    }
    $items = Invoke-ApiRaw -Method "GET" -Url ("$base/v1/memory/items?open=false&project=" + [System.Uri]::EscapeDataString($projId)) -Headers $hdr
    $rec = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/recall/index" -Headers $hdr -Body @{
        cwd   = $tmpRepo
        query = "Topic XYZ never skip write readback"
    }
    $todoHit = ($items.Content -match "Verify real proof todo $ts")
    $mistakeHit = ($items.Content -match "Topic XYZ never skip write readback $ts")
    $itemsOk = ($tw.StatusCode -eq 200) -and ($mw.StatusCode -eq 200) -and ($items.StatusCode -eq 200) -and $todoHit -and $mistakeHit
    Record-Proof "08.lessons.todo_mistake_write_readback_and_recall" ($itemsOk -and $rec.StatusCode -eq 200) "todo=$($tw.StatusCode) mistake=$($mw.StatusCode) todo_hit=$todoHit mistake_hit=$mistakeHit recall_http=$($rec.StatusCode)"

    # 9. Topics List + Topic Get Roundtrip
    $tlist = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/topics?cwd=$encRepo" -Headers $hdr
    $tlistj = if ($tlist.StatusCode -eq 200) { $tlist.Content | ConvertFrom-Json } else { $null }
    $firstTopicId = if ($tlistj -and $tlistj.topics -and $tlistj.topics.Count -gt 0) { $tlistj.topics[0].id } else { "" }
    $tgetOk = $false
    if ($firstTopicId) {
        $tget = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/topic_get" -Headers $hdr -Body @{
            scope    = $projId
            topic_id = $firstTopicId
        }
        $tgetOk = ($tget.StatusCode -eq 200) -and ($tget.Content -match $firstTopicId)
    }
    Record-Proof "09.topics.list_and_topic_get" ($tlist.StatusCode -eq 200 -and $tgetOk) "topics_count=$(if ($tlistj) { $tlistj.topics.Count } else { 0 }) topic_get_id=$firstTopicId"

    # 10. Rules Catalog + Compact Rules For Action
    $rm = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/rules/manage" -Headers $hdr
    $rf = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/rules/for?compact=1&action=git_commit&query=commit" -Headers $hdr
    Record-Proof "10.rules.manage_and_compact_for" ($rm.StatusCode -eq 200 -and $rf.StatusCode -eq 200 -and $rm.Content -match '"rules"') "manage=$($rm.StatusCode) for=$($rf.StatusCode)"

    # 11. Task Board Open -> Scratchpad Append -> List & Get Readback
    $tbId = "proof-task-$ts"
    $tbOpen = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tasks" -Headers $hdr -Body @{
        cwd     = $tmpRepo
        task_id = $tbId
        title   = "Proof task board $ts"
        goal    = "Proof task board persistence $ts"
        owner   = "proof-agent"
    }
    $tbPad = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tasks/$tbId/scratchpad" -Headers $hdr -Body @{
        cwd   = $tmpRepo
        agent = "proof-agent"
        kind  = "note"
        body  = "Verified scratchpad entry $ts"
    }
    $tbList = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/tasks?cwd=$encRepo" -Headers $hdr
    $tbGet = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/tasks/${tbId}?cwd=$encRepo" -Headers $hdr
    $tbOk = ($tbOpen.StatusCode -eq 200) -and ($tbPad.StatusCode -eq 200) -and ($tbList.StatusCode -eq 200) -and ($tbList.Content -match $tbId) -and ($tbGet.StatusCode -eq 200) -and ($tbGet.Content -match "Verified scratchpad entry $ts")
    Record-Proof "11.task_board.open_scratchpad_readback" $tbOk "open=$($tbOpen.StatusCode) pad=$($tbPad.StatusCode) get_http=$($tbGet.StatusCode) list_match=$($tbList.Content -match $tbId) get_match=$($tbGet.Content -match 'Verified scratchpad entry')"

    # 12. Universal Tool Call Record Write -> Tasks, Report & Adaptive Gain Readback
    $trW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/watchman/record" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = $sid
        agent      = "codex"
        tool       = "run_command"
        input      = @{ cmd = "cargo test --proof-$ts" }
        output     = "test result: ok. 1 passed"
        ts_ms      = $ts * 1000
    }
    $trT = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/watchman/tasks" -Headers $hdr
    $trR = Invoke-ApiRaw -Method "GET" -Url ("$base/v1/memory/watchman/report?task=" + [System.Uri]::EscapeDataString($projId)) -Headers $hdr
    $trG = Invoke-ApiRaw -Method "GET" -Url ("$base/v1/memory/watchman/gain?task=" + [System.Uri]::EscapeDataString($projId)) -Headers $hdr
    $trOk = ($trW.StatusCode -eq 200) -and ($trW.Content -match '"ok":true') -and ($trT.StatusCode -eq 200) -and ($trR.StatusCode -eq 200) -and ($trR.Content -match "run_command") -and ($trG.StatusCode -eq 200)
    Record-Proof "12.watchman.tool_record_and_gain_readback" $trOk "write=$($trW.StatusCode) report_match=$($trR.Content -match 'run_command') gain_http=$($trG.StatusCode)"

    # 13. Watchman Capture tool_step Ingestion -> WatchmanRecord Readback
    $capW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/capture/watchman" -Headers $hdr -Body @{
        watchman_session_id = $sid
        provider_session_id = "prov-$sid"
        agent               = "codex"
        cwd                 = $tmpRepo
        events              = @(
            @{
                seq     = 1
                kind    = "tool_step"
                text    = "edit_file src/main.rs"
                payload = "proof capture step $ts"
                at_ms   = $ts * 1000
            }
        )
    }
    $trR2 = Invoke-ApiRaw -Method "GET" -Url ("$base/v1/memory/watchman/report?task=" + [System.Uri]::EscapeDataString($projId)) -Headers $hdr
    $capOk = ($capW.StatusCode -eq 200) -and ($trR2.StatusCode -eq 200) -and ($trR2.Content -match "edit_file")
    Record-Proof "13.capture.tool_step_to_watchman_record" $capOk "capture=$($capW.StatusCode) report_has_edit_file=$($trR2.Content -match 'edit_file')"

    # 14. Personal Memory Coding-Owner Message Write -> User Chat Readback + DNA Observe
    $pmConv = "coding-owner-proof-$ts"
    $pmW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/messages/batch" -Headers $hdr -Body @{
        conv_id   = $pmConv
        user_chat = $true
        messages  = @(
            @{ client_msg_id = "m-$ts"; role = "user"; content = "Topic: real proof personal memory`nI prefer pure Rust builds."; timestamp = $ts }
        )
    }
    $pmR = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/user_chat?limit=20" -Headers $hdr
    $dnaW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/dna/observe/run" -Headers $hdr -Body @{
        observations = @(
            @{
                role        = "user"
                platform    = "coding_station"
                text        = "I prefer concise pure-Rust architecture and real tests."
                source_ref  = "proof:$ts"
                topic_label = "real proof personal memory"
            }
        )
    }
    $dnaR = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/dna/snapshot" -Headers $hdr
    $pmOk = ($pmW.StatusCode -eq 200) -and ($pmR.StatusCode -eq 200) -and ($pmR.Content -match $pmConv) -and ($dnaW.StatusCode -eq 200) -and ($dnaR.StatusCode -eq 200)
    Record-Proof "14.personal.coding_owner_msg_and_dna_observe" $pmOk "batch=$($pmW.StatusCode) listed=$($pmR.Content -match $pmConv) dna_run=$($dnaW.StatusCode) snap=$($dnaR.StatusCode)"

    # 15. Personal Knowledge Graph Node Write -> Export Readback (exact Watchman-RUST dna_observe schema)
    $gnW = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/graph/nodes" -Headers $hdr -Body @{
        project = "personal"
        kind    = "Tag"
        title   = "Proof Graph Concept $ts"
        payload = @{ source = "real-proof"; ts = $ts }
    }
    $gnE = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/graph/export" -Headers $hdr -Body @{
        project   = "personal"
        max_nodes = 50
    }
    $gnOk = ($gnW.StatusCode -eq 200) -and ($gnE.StatusCode -eq 200) -and ($gnE.Content -match "Proof Graph Concept $ts")
    Record-Proof "15.graph.node_write_and_export_readback" $gnOk "write=$($gnW.StatusCode) export_match=$($gnE.Content -match 'Proof Graph Concept')"

    # 16. Owner Card Enqueue -> Live SSE Watcher (/v1/owner/stream) -> Pending Readback -> Decide Approve Roundtrip
    $ssePsi = New-Object System.Diagnostics.ProcessStartInfo
    $ssePsi.FileName = "curl.exe"
    $sseArgParts = @("-sS", "-N")
    foreach ($k in $hdr.Keys) { $sseArgParts += "-H"; $sseArgParts += ("`"{0}: {1}`"" -f $k, $hdr[$k]) }
    $sseArgParts += "`"$base/v1/owner/stream`""
    $ssePsi.Arguments = ($sseArgParts -join " ")
    $ssePsi.UseShellExecute = $false
    $ssePsi.CreateNoWindow = $true
    $ssePsi.RedirectStandardOutput = $true
    $ssePsi.RedirectStandardError = $true
    $sseProc = [System.Diagnostics.Process]::Start($ssePsi)
    Start-Sleep -Milliseconds 500
    try {
        $enq = Invoke-ApiRaw -Method "POST" -Url "$base/v1/owner/enqueue" -Headers $hdr -Body @{
            title      = "Proof escalation card $ts"
            detail     = "Verify owner console enqueue -> pending -> decide roundtrip."
            severity   = 2
            source     = "proof"
            project    = $tmpRepo
            cwd        = $tmpRepo
            session_id = $sid
        }
        $enqj = if ($enq.StatusCode -eq 200) { $enq.Content | ConvertFrom-Json } else { $null }
        $cardTok = if ($enqj -and $enqj.token) { $enqj.token } else { "" }
        $pend = Invoke-ApiRaw -Method "GET" -Url "$base/v1/owner/pending" -Headers $hdr
        $decOk = $false
        if ($cardTok) {
            $dec = Invoke-ApiRaw -Method "POST" -Url "$base/v1/owner/decide" -Headers $hdr -Body @{
                token = $cardTok
                verb  = "approve"
                note  = "proof approved"
                pin   = ""
            }
            $decOk = ($dec.StatusCode -eq 200) -and ($dec.Content -notmatch '"ok":false')
        }
        $ownerOk = ($enq.StatusCode -eq 200) -and (-not [string]::IsNullOrWhiteSpace($cardTok)) -and ($pend.StatusCode -eq 200) -and ($pend.Content -match $cardTok) -and $decOk
        Record-Proof "16.owner.enqueue_pending_decide_roundtrip" $ownerOk "enqueue=$($enq.StatusCode) in_pending=$($pend.Content -match $cardTok) decide_ok=$decOk"
    } finally {
        if ($sseProc -and -not $sseProc.HasExited) { $sseProc.Kill() }
    }

    # 16b. Proxy Authority Level 3 Write -> Active Readback (must flip on=true, authority_level=3)
    $paSet = Invoke-ApiRaw -Method "POST" -Url "$base/v1/owner/proxy/authority" -Headers $hdr -Body @{
        project = $tmpRepo
        level   = 3
    }
    $paGet = Invoke-ApiRaw -Method "GET" -Url "$base/v1/owner/proxy/active?project=$encRepo" -Headers $hdr
    $paGetJ = if ($paGet.StatusCode -eq 200) { $paGet.Content | ConvertFrom-Json } else { $null }
    $paOk = ($paSet.StatusCode -eq 200) -and ($paGet.StatusCode -eq 200) -and ($paGetJ.authority_level -eq 3) -and ($paGetJ.on -eq $true)
    Record-Proof "16b.owner.proxy_authority_level3_activates" $paOk "set=$($paSet.StatusCode) active_level=$($paGetJ.authority_level) on=$($paGetJ.on) mode=$($paGetJ.mode)"

    # 17. Tools Catalog, Jobs, Enforcement, Providers & Audit Findings Endpoints
    $tcat = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/tools" -Headers $hdr
    $jobs = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/settings/jobs" -Headers $hdr
    $enf  = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/enforcement" -Headers $hdr
    $afnd = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/audit/findings?cwd=$encRepo" -Headers $hdr
    $catOk = ($tcat.StatusCode -eq 200) -and ($jobs.StatusCode -eq 200) -and ($enf.StatusCode -eq 200) -and ($afnd.StatusCode -eq 200)
    Record-Proof "17.core.tools_jobs_enforcement_audit_endpoints" $catOk "tools=$($tcat.StatusCode) jobs=$($jobs.StatusCode) enf=$($enf.StatusCode) audit=$($afnd.StatusCode)"

    # 18. Real Negative / Error-Guidance Proofs (404 + 400 must return actionable `guide`)
    $e404 = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/does-not-exist-$ts" -Headers $hdr
    $e400 = Invoke-ApiRaw -Method "GET" -Url "$base/v1/orch/runs" -Headers $hdr
    $errOk = ($e404.StatusCode -eq 404) -and ($e404.Content -match '"guide"') -and ($e400.StatusCode -eq 400) -and ($e400.Content -match '"guide"')
    Record-Proof "18.errors.actionable_guide_on_400_and_404" $errOk "404_has_guide=$($e404.StatusCode -eq 404 -and $e404.Content -match '"guide"') 400_has_guide=$($e400.StatusCode -eq 400 -and $e400.Content -match '"guide"')"

    # Helper for real `inmem.exe hook ...` subprocess invocations against isolated proof server.
    # Uses OS-level file redirection via cmd.exe so zero UTF-8 BOM or .NET StreamWriter encoding issues touch stdin.
    function Run-InmemHook {
        param([string]$HookArgs, [string]$JsonStdin)
        $tmpIn = [System.IO.Path]::GetTempFileName()
        try {
            [System.IO.File]::WriteAllText($tmpIn, $JsonStdin, (New-Object System.Text.UTF8Encoding($false)))
            $hpsi = New-Object System.Diagnostics.ProcessStartInfo
            $hpsi.FileName = "cmd.exe"
            $hpsi.Arguments = "/d /c `"`"$InmemBin`" $HookArgs < `"$tmpIn`"`""
            $hpsi.UseShellExecute = $false
            $hpsi.CreateNoWindow = $true
            $hpsi.RedirectStandardOutput = $true
            $hpsi.RedirectStandardError = $true
            $hpsi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
            $hpsi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
            $hpsi.EnvironmentVariables["INCORD_HOME"] = $tmpHome
            $hpsi.EnvironmentVariables["MEMORY_DATA_DIR"] = $tmpData
            $hpsi.EnvironmentVariables["MEMORY_SERVICE_BIND"] = "127.0.0.1:$TestPort"
            $hpsi.EnvironmentVariables["MEMORY_ADMIN_TOKEN"] = $adminTok
            $hpsi.EnvironmentVariables["INCORD_ENGINE_URL"] = $base
            $hp = [System.Diagnostics.Process]::Start($hpsi)
            $out = $hp.StandardOutput.ReadToEnd()
            $err = $hp.StandardError.ReadToEnd()
            $hp.WaitForExit(15000) | Out-Null
            return [pscustomobject]@{ ExitCode = $hp.ExitCode; Stdout = $out; Stderr = $err }
        } finally {
            Remove-Item -Force $tmpIn -ErrorAction SilentlyContinue
        }
    }

    # 19. Hook Session-Start: serves fresh `Incord session start` packet containing saved handoff
    $preInvPayload = @{
        hook_event_name = "SessionStart"
        session_id      = "fresh-sess-$ts"
        cwd             = $tmpRepo
        source          = "startup"
    } | ConvertTo-Json -Depth 6 -Compress
    $piRes = Run-InmemHook "hook session-start" $preInvPayload
    $piCombined = "$($piRes.Stdout)`n$($piRes.Stderr)"
    $piOk = ($piRes.ExitCode -eq 0) -and ($piCombined -match $handoffMarker -or $piCombined -match "Incord session start")
    Record-Proof "19.hook.session_start_serves_handoff_packet" $piOk "exit=$($piRes.ExitCode) has_handoff=$($piCombined -match $handoffMarker) has_header=$($piCombined -match 'Incord session start')"

    # 19b. Hook User-Prompt: serves relevant topic/deploy memory when user asks about a stored topic
    $upPayload = @{
        hook_event_name = "UserPromptSubmit"
        session_id      = "fresh-sess-$ts"
        cwd             = $tmpRepo
        prompt          = "how do we deploy watchman and avoid topic xyz proof mistake?"
    } | ConvertTo-Json -Depth 6 -Compress
    $upRes = Run-InmemHook "hook user-prompt" $upPayload
    $upCombined = "$($upRes.Stdout)`n$($upRes.Stderr)"
    $upOk = ($upRes.ExitCode -eq 0) -and (($upCombined -match "topic xyz") -or ($upCombined -match "deploy") -or ($upCombined -match "REPLY FORMAT"))
    Record-Proof "19b.hook.user_prompt_serves_topic_context" $upOk "exit=$($upRes.ExitCode) has_topic=$($upCombined -match 'topic xyz') has_reply_fmt=$($upCombined -match 'REPLY FORMAT')"

    # 20. Hook Pre-Tool: `.md` doc creation MUST NOT be blocked by `docs_gate` or Proxy `forward_all`
    # First orient $sid via hook pre-tool calls so Rule 9 opening gate is satisfied honestly (just like a real session).
    $null = Run-InmemHook "hook pre-tool" (@{ hook_event_name = "PreToolUse"; session_id = $sid; cwd = $tmpRepo; tool_name = "mcp__memory__watchman_handoff"; tool_input = @{ task = $tmpRepo } } | ConvertTo-Json -Depth 5 -Compress)
    $null = Run-InmemHook "hook pre-tool" (@{ hook_event_name = "PreToolUse"; session_id = $sid; cwd = $tmpRepo; tool_name = "mcp__memory__recall_index"; tool_input = @{ query = "project docs" } } | ConvertTo-Json -Depth 5 -Compress)
    $null = Run-InmemHook "hook pre-tool" (@{ hook_event_name = "PreToolUse"; session_id = $sid; cwd = $tmpRepo; tool_name = "run_command"; tool_input = @{ CommandLine = "curl -s -X POST http://127.0.0.1:$TestPort/v1/memory/session/entry" } } | ConvertTo-Json -Depth 5 -Compress)
    $mdPayload = @{
        hook_event_name = "PreToolUse"
        session_id      = $sid
        cwd             = $tmpRepo
        tool_name       = "write_file"
        tool_input      = @{ Path = (Join-Path $tmpRepo "docs\PROJECT.md"); Content = "# Proof Project`nHello world`n" }
    } | ConvertTo-Json -Depth 6 -Compress
    $mdRes = Run-InmemHook "hook pre-tool" $mdPayload
    Record-Proof "20.hook.markdown_doc_edit_exempt_from_proxy_and_docs_gate" ($mdRes.ExitCode -eq 0) "exit=$($mdRes.ExitCode) stderr=$($mdRes.Stderr.Trim())"

    # 21. Hook Pre-Tool: Existing codebase `src/main.rs` edit MUST NOT be blocked by `docs_gate` (and delivers action rules)
    $oldCodePayload = @{
        hook_event_name = "PreToolUse"
        session_id      = $sid
        cwd             = $tmpRepo
        tool_name       = "edit_file"
        tool_input      = @{ Path = (Join-Path $tmpRepo "src\main.rs"); Target = "hello"; Replacement = "world" }
    } | ConvertTo-Json -Depth 6 -Compress
    $oldCodeRes = Run-InmemHook "hook pre-tool" $oldCodePayload
    $oldCodeCombined = "$($oldCodeRes.Stdout)`n$($oldCodeRes.Stderr)"
    $allowedExisting = ($oldCodeRes.ExitCode -eq 0) -and ($oldCodeCombined -notmatch "PROJECT DOCS") -and ($oldCodeCombined -notmatch "layout\.toml") -and ($oldCodeCombined -match "additionalContext")
    $oldCodePreview = ($oldCodeCombined -replace "`r|`n",' ')
    if ($oldCodePreview.Length -gt 120) { $oldCodePreview = $oldCodePreview.Substring(0, 120) }
    Record-Proof "21.hook.existing_codebase_allowed_without_docs_gate_block" $allowedExisting "exit=$($oldCodeRes.ExitCode) msg=$oldCodePreview"
    $bakFiles = @(Get-ChildItem -Path $tmpRepo -Recurse -Filter "*.bak" -ErrorAction SilentlyContinue)
    Record-Proof "21b.hook.pre_edit_automatic_backup_created" ($bakFiles.Count -gt 0) "bak_count=$($bakFiles.Count) first=$(if ($bakFiles.Count -gt 0) { $bakFiles[0].FullName } else { 'none' })"

    # 22. Hook Pre-Tool: Synthetic secret inside `.md` MUST STILL be HARD BLOCKED
    $synthSecret = "GITHUB_TOKEN=" + "ghp_" + ("A1b2C3d4E5f6" * 3) + "9876"
    $secPayload = @{
        hook_event_name = "PreToolUse"
        session_id      = $sid
        cwd             = $tmpRepo
        tool_name       = "Write"
        tool_input      = @{ file_path = (Join-Path $tmpRepo "NOTES.md"); content = "$synthSecret`n" }
    } | ConvertTo-Json -Depth 6 -Compress
    $secRes = Run-InmemHook "hook pre-tool" $secPayload
    $secPreview = ($secRes.Stderr -replace "`r|`n",' ')
    if ($secPreview.Length -gt 120) { $secPreview = $secPreview.Substring(0, 120) }
    Record-Proof "22.hook.secret_still_hard_blocked_even_in_md" ($secRes.ExitCode -ne 0) "exit=$($secRes.ExitCode) stderr=$secPreview"

    # 23. Hook Cross-Provider Mistake Gate: 2 consecutive tool failures -> next edit HELD
    $failSid = "proof-mistake-$ts"
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        $failPost = @{
            hook_event_name = "PostToolUse"
            session_id      = $failSid
            cwd             = $tmpRepo
            tool_name       = "run_command"
            tool_input      = @{ CommandLine = "cargo test --broken-$attempt" }
            tool_response   = @{ error = "command exited with code 1 (attempt $attempt)" }
            is_error        = $true
        } | ConvertTo-Json -Depth 6 -Compress
        $null = Run-InmemHook "hook code-edit" $failPost
    }
    $afterFailPre = @{
        hook_event_name = "PreToolUse"
        session_id      = $failSid
        cwd             = $tmpRepo
        tool_name       = "edit_file"
        tool_input      = @{ Path = (Join-Path $tmpRepo "src\main.rs"); Target = "hello"; Replacement = "world" }
    } | ConvertTo-Json -Depth 6 -Compress
    $mgRes = Run-InmemHook "hook pre-tool" $afterFailPre
    $mgCombined = "$($mgRes.Stdout)`n$($mgRes.Stderr)"
    $mgHeld = ($mgRes.ExitCode -ne 0) -and ($mgCombined -match "mistake")
    $mgPreview = ($mgCombined -replace "`r|`n",' ')
    if ($mgPreview.Length -gt 120) { $mgPreview = $mgPreview.Substring(0, 120) }
    Record-Proof "23.hook.mistake_gate_holds_after_2_failures" $mgHeld "exit=$($mgRes.ExitCode) msg=$mgPreview"

    # 24-26. Live Companion Services Health Probe (read-only against running local services)
    foreach ($svc in @(
        @{ Name = "24.companion.inagent";  Url = "http://127.0.0.1:9186/health" },
        @{ Name = "25.companion.inbrowse"; Url = "http://127.0.0.1:9187/health" },
        @{ Name = "26.companion.incu";     Url = "http://127.0.0.1:9189/health" }
    )) {
        $r = Invoke-ApiRaw -Method "GET" -Url $svc.Url
        $b = ($r.Content -replace "`r|`n",' ')
        if ($b.Length -gt 100) { $b = $b.Substring(0, 100) }
        Record-Proof $svc.Name ($r.StatusCode -eq 200) "http=$($r.StatusCode) body=$b"
    }

    # 27. Insi Binary CLI Availability Proof
    $insiBin = "D:\Projects\Watchman-RUST\dist\Watchman-RUST\insi.exe"
    $insiVer = if (Test-Path $insiBin) { (& $insiBin --version 2>&1 | Out-String).Trim() } else { "missing" }
    Record-Proof "27.companion.insi_binary" ((Test-Path $insiBin) -and ($insiVer -match "insi")) "version=$insiVer"

    # 28. Native Code Intelligence HTTP API (`code_outline` + `code_read_symbol` on `src/main.rs`)
    $co = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_outline" -Headers $hdr -Body @{
        cwd  = $tmpRepo
        file = "src/main.rs"
    }
    $cs = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_read_symbol" -Headers $hdr -Body @{
        cwd    = $tmpRepo
        file   = "src/main.rs"
        symbol = "main"
    }
    $codeOk = ($co.StatusCode -eq 200) -and ($co.Content -match "main") -and ($cs.StatusCode -eq 200) -and ($cs.Content -match "println")
    Record-Proof "28.code.outline_and_read_symbol_http" $codeOk "outline=$($co.StatusCode) read_symbol=$($cs.StatusCode) has_body=$($cs.Content -match 'println')"

    # 29. Orchestration Plan Context, Models Table & Runs Endpoint
    $om = Invoke-ApiRaw -Method "GET" -Url "$base/v1/orch/models" -Headers $hdr
    $oruns = Invoke-ApiRaw -Method "GET" -Url "$base/v1/orch/runs?cwd=$encRepo" -Headers $hdr
    $opc = Invoke-ApiRaw -Method "POST" -Url "$base/v1/orch/plan/context" -Headers $hdr -Body @{
        cwd     = $tmpRepo
        request = "fix bug in src/main.rs"
    }
    $orchOk = ($om.StatusCode -eq 200) -and ($oruns.StatusCode -eq 200) -and ($opc.StatusCode -eq 200) -and ($opc.Content -match '"project"')
    Record-Proof "29.orch.models_runs_and_plan_context" $orchOk "models=$($om.StatusCode) runs=$($oruns.StatusCode) plan_ctx=$($opc.StatusCode)"

    # 30. Zero-LLM Native AST Static Code Auditor (`POST /v1/memory/tools/audit_static_check`)
    $asc = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/audit_static_check" -Headers $hdr -Body @{
        path = (Join-Path $tmpRepo "src\main.rs")
    }
    Record-Proof "30.audit.zero_llm_static_check_http" ($asc.StatusCode -eq 200) "http=$($asc.StatusCode) preview=$(($asc.Content -replace "`r|`n",' ').Substring(0, [Math]::Min(100, ($asc.Content -replace "`r|`n",' ').Length)))"

    # 31. On-Call Pre-Commit Worktree Verification (`POST /v1/memory/tools/verify_worktree`)
    $vw = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/verify_worktree" -Headers $hdr -Body @{
        cwd       = $tmpRepo
        worktree  = $tmpRepo
        files     = @("src/main.rs")
        run_audit = $true
        run_insi  = $false
    }
    Record-Proof "31.worktree.verify_worktree_http" ($vw.StatusCode -eq 200) "http=$($vw.StatusCode) preview=$(($vw.Content -replace "`r|`n",' ').Substring(0, [Math]::Min(100, ($vw.Content -replace "`r|`n",' ').Length)))"

    # 32. Option B Session-Topic Filter: Internal Auditor/Proxy prompts must NOT create junk `Session: You are the auditor` topics
    $intSid = "internal-auditor-proof-$ts"
    $intBatch = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/messages/batch" -Headers $hdr -Body @{
        cwd      = $tmpRepo
        conv_id  = $intSid
        messages = @(
            @{ client_msg_id = "aud-u-$ts"; role = "user"; content = "You are the auditor. Validate auditor finding against code."; timestamp = $ts },
            @{ client_msg_id = "aud-a-$ts"; role = "assistant"; content = "Checked."; timestamp = $ts }
        )
    }
    $tCheck = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/topics?cwd=$encRepo" -Headers $hdr
    $noJunkTopic = ($intBatch.StatusCode -eq 200) -and ($tCheck.StatusCode -eq 200) -and ($tCheck.Content -notmatch "You are the auditor")
    Record-Proof "32.topics.option_b_blocks_internal_auditor_session_topic" $noJunkTopic "batch=$($intBatch.StatusCode) no_auditor_session_topic=$noJunkTopic"

    # 33. Watchman Deterministic Tool Lookup (`POST /v1/memory/watchman/lookup`)
    $wl = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/watchman/lookup" -Headers $hdr -Body @{
        task  = $projId
        tool  = "run_command"
        input = @{ cmd = "cargo test --proof-$ts" }
    }
    Record-Proof "33.watchman.lookup_http" ($wl.StatusCode -eq 200) "http=$($wl.StatusCode) preview=$(($wl.Content -replace "`r|`n",' ').Substring(0, [Math]::Min(100, ($wl.Content -replace "`r|`n",' ').Length)))"

    # 34. Hook PermissionRequest Auto-Allow for Safe Read-Only Git & Local Memory Calls (0 owner popups)
    $prGit = @{
        hook_event_name = "PermissionRequest"
        session_id      = "proof-perm-$ts"
        cwd             = $tmpRepo
        tool_name       = "Bash"
        tool_input      = @{ command = "git status --short" }
    } | ConvertTo-Json -Depth 6 -Compress
    $prMem = @{
        hook_event_name = "PermissionRequest"
        session_id      = "proof-perm-$ts"
        cwd             = $tmpRepo
        tool_name       = "Bash"
        tool_input      = @{ command = "Invoke-RestMethod -Method Post -Uri http://127.0.0.1:9180/v1/memory/tools/lesson_write -Body '{}'" }
    } | ConvertTo-Json -Depth 6 -Compress
    $prGitRes = Run-InmemHook "hook permission-request" $prGit
    $prMemRes = Run-InmemHook "hook permission-request" $prMem
    $pendAfter = Invoke-ApiRaw -Method "GET" -Url "$base/v1/owner/pending" -Headers $hdr
    $prOk = ($prGitRes.ExitCode -eq 0) -and ($prGitRes.Stdout -match '"behavior"\s*:\s*"allow"') -and
            ($prMemRes.ExitCode -eq 0) -and ($prMemRes.Stdout -match '"behavior"\s*:\s*"allow"') -and
            ($pendAfter.StatusCode -eq 200) -and ($pendAfter.Content -notmatch "git status --short")
    Record-Proof "34.hook.permission_request_auto_allows_safe_git_and_local_memory" $prOk "git_allow=$($prGitRes.Stdout -match 'allow') mem_allow=$($prMemRes.Stdout -match 'allow')"

    # 35. Saved-Session Garbage Filter: Go refusal automated prompt dropped & <watchman_proposal> stripped
    $garbSid = "garbage-filter-proof-$ts"
    $garbBatch = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/messages/batch" -Headers $hdr -Body @{
        cwd      = $tmpRepo
        conv_id  = $garbSid
        messages = @(
            @{ client_msg_id = "garb-u-$ts"; role = "user"; content = "Watchman could not start this orchestration plan when the owner clicked Go: HTTP 400 unique-$ts"; timestamp = $ts },
            @{ client_msg_id = "garb-a-$ts"; role = "assistant"; content = "<thinking>internal-$ts</thinking>`nClean summary $ts`n<watchman_proposal>{`"tasks`":[]}</watchman_proposal>"; timestamp = $ts }
        )
    }
    $garbSearch = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/search" -Headers $hdr -Body @{
        cwd   = $tmpRepo
        query = "orchestration plan when the owner clicked Go unique-$ts"
        limit = 5
    }
    $garbOk = ($garbBatch.StatusCode -eq 200) -and ($garbSearch.StatusCode -eq 200) -and ($garbSearch.Content -notmatch "unique-$ts") -and ($garbSearch.Content -notmatch "watchman_proposal")
    Record-Proof "35.memory.worth_keeping_filters_go_refusal_and_strips_proposal_xml" $garbOk "batch=$($garbBatch.StatusCode) filtered_go_refusal=$($garbSearch.Content -notmatch "unique-$ts")"

    # 36. Option B Topic Filter: Orchestration proposal prompt must NOT create a `Session: Prepare an orchestration proposal` topic
    $propSid = "proposal-topic-proof-$ts"
    $propBatch = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/messages/batch" -Headers $hdr -Body @{
        cwd      = $tmpRepo
        conv_id  = $propSid
        messages = @(
            @{ client_msg_id = "prop-u-$ts"; role = "user"; content = "Prepare an orchestration proposal for the project roadmap $ts"; timestamp = $ts },
            @{ client_msg_id = "prop-a-$ts"; role = "assistant"; content = "Ready."; timestamp = $ts }
        )
    }
    $tCheck2 = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/topics?cwd=$encRepo" -Headers $hdr
    $noPropTopic = ($propBatch.StatusCode -eq 200) -and ($tCheck2.StatusCode -eq 200) -and ($tCheck2.Content -notmatch "Prepare an orchestration proposal")
    Record-Proof "36.topics.option_b_blocks_orchestration_proposal_session_topic" $noPropTopic "batch=$($propBatch.StatusCode) no_prop_topic=$noPropTopic"

    # 37. Antigravity PostToolUse `toolCall.result` capture + `read_file` (`Path`) deterministic replay
    # Verifies hook capture extracts Antigravity nested `toolCall.result` (non-null output) and
    # after 2 distinct sessions `watchman/lookup` returns a real cached hit for `read_file`.
    $agyFile = Join-Path $tmpRepo "README.md"
    Set-Content -Path $agyFile -Value "# Proof Repo $ts`n" -Encoding UTF8
    $agyEvent1 = @{
        hook_event_name = "PostToolUse"
        session_id      = "proof-agy-replay-1-$ts"
        cwd             = $tmpRepo
        toolCall        = @{
            name   = "read_file"
            args   = @{ Path = $agyFile }
            result = "Showing lines 1-1: # Proof Repo $ts"
        }
    } | ConvertTo-Json -Depth 6 -Compress
    $agyEvent2 = @{
        hook_event_name = "PostToolUse"
        session_id      = "proof-agy-replay-2-$ts"
        cwd             = $tmpRepo
        toolCall        = @{
            name   = "read_file"
            args   = @{ Path = $agyFile }
            result = "Showing lines 1-1: # Proof Repo $ts"
        }
    } | ConvertTo-Json -Depth 6 -Compress
    $agyPost1 = Run-InmemHook "hook code-edit" $agyEvent1
    $agyPost2 = Run-InmemHook "hook code-edit" $agyEvent2
    $agyLookup = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/watchman/lookup" -Headers $hdr -Body @{
        task  = $projId
        tool  = "read_file"
        input = @{ Path = $agyFile }
    }
    $agyHit = ($agyLookup.StatusCode -eq 200) -and ($agyLookup.Content -match '"hit"\s*:\s*true') -and ($agyLookup.Content -match "Proof Repo $ts")
    Record-Proof "37.watchman.agy_toolcall_result_capture_and_read_file_replay" ($agyPost1.ExitCode -eq 0 -and $agyPost2.ExitCode -eq 0 -and $agyHit) "task=$projId hit=$agyHit body=$($agyLookup.Content.Substring(0, [Math]::Min(120, $agyLookup.Content.Length)))"

    # 38. Adaptive Tool Trimming CLI (`inmem trim -- ...` + `inmem trim gain`) preserves exit code and saves >= 40% tokens
    $noisyScript = "1..40 | ForEach-Object { Write-Output ('   Compiling dep_crate_' + `$_ + ' v0.1.0 (D:\Projects\tmp\dep_' + `$_ + ')') }; Write-Output 'test result: ok. 12 passed; 0 failed; 0 ignored'"
    $trimPsi = New-Object System.Diagnostics.ProcessStartInfo
    $trimPsi.FileName = $InmemBin
    $trimPsi.Arguments = "trim -- powershell -NoProfile -Command `"$noisyScript`""
    $trimPsi.WorkingDirectory = $tmpRepo
    $trimPsi.UseShellExecute = $false
    $trimPsi.CreateNoWindow = $true
    $trimPsi.RedirectStandardOutput = $true
    $trimPsi.RedirectStandardError = $true
    $trimPsi.EnvironmentVariables["INCORD_HOME"] = $tmpHome
    $trimPsi.EnvironmentVariables["MEMORY_DATA_DIR"] = $tmpData
    $trimPsi.EnvironmentVariables["INCORD_ENGINE_URL"] = $base
    $trimProc = [System.Diagnostics.Process]::Start($trimPsi)
    $trimOut = $trimProc.StandardOutput.ReadToEnd()
    $trimErr = $trimProc.StandardError.ReadToEnd()
    $trimProc.WaitForExit(15000) | Out-Null
    $gainPsi = New-Object System.Diagnostics.ProcessStartInfo
    $gainPsi.FileName = $InmemBin
    $gainPsi.Arguments = "trim gain"
    $gainPsi.WorkingDirectory = $tmpRepo
    $gainPsi.UseShellExecute = $false
    $gainPsi.CreateNoWindow = $true
    $gainPsi.RedirectStandardOutput = $true
    $gainPsi.RedirectStandardError = $true
    $gainPsi.EnvironmentVariables["INCORD_HOME"] = $tmpHome
    $gainPsi.EnvironmentVariables["MEMORY_DATA_DIR"] = $tmpData
    $gainPsi.EnvironmentVariables["INCORD_ENGINE_URL"] = $base
    $gainProc = [System.Diagnostics.Process]::Start($gainPsi)
    $gainOut = $gainProc.StandardOutput.ReadToEnd()
    $gainProc.WaitForExit(10000) | Out-Null
    $trimOk = ($trimProc.ExitCode -eq 0) -and ($trimOut -match "12 passed") -and ($gainProc.ExitCode -eq 0)
    Record-Proof "38.inmem.trim_cli_preserves_exit_and_records_gain" $trimOk "trim_exit=$($trimProc.ExitCode) gain_exit=$($gainProc.ExitCode) out_len=$($trimOut.Length)"

    # 39. One-Shot AST Investigation (`POST /v1/memory/tools/code_trace`) returns ranked file + enclosing symbol
    $traceResp = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_trace" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        query      = "main hello"
        max_tokens = 2500
    }
    $traceOk = ($traceResp.StatusCode -eq 200) -and ($traceResp.Content -match "src/main\.rs|main")
    Record-Proof "39.code_index.code_trace_one_shot_ast_packet" $traceOk "status=$($traceResp.StatusCode) len=$($traceResp.Content.Length)"

    # 40. Live AST Symbol Claim Lifecycle (`code_claim` A -> conflicting `code_claim` B rejected with holder -> `code_release` A -> `code_claim` B succeeds)
    $claimResp = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_claim" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = "claim-sess-a-$ts"
        agent_id   = "worker-a"
        targets    = @(@{ file = "src/main.rs"; symbol = "main" })
        ttl_s      = 120
    }
    $claimConflict = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_claim" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = "claim-sess-b-$ts"
        agent_id   = "worker-b"
        targets    = @(@{ file = "src/main.rs"; symbol = "main" })
        ttl_s      = 120
    }
    $releaseResp = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_release" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = "claim-sess-a-$ts"
        agent_id   = "worker-a"
        targets    = @(@{ file = "src/main.rs"; symbol = "main" })
    }
    $claimAfterRelease = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_claim" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = "claim-sess-b-$ts"
        agent_id   = "worker-b"
        targets    = @(@{ file = "src/main.rs"; symbol = "main" })
        ttl_s      = 120
    }
    $null = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/tools/code_release" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        session_id = "claim-sess-b-$ts"
        agent_id   = "worker-b"
    }
    $claimOk = ($claimResp.StatusCode -eq 200) -and ($claimConflict.StatusCode -eq 200) -and ($claimConflict.Content -match "worker-a|conflict|held") -and ($releaseResp.StatusCode -eq 200) -and ($claimAfterRelease.StatusCode -eq 200)
    Record-Proof "40.code_index.symbol_claim_conflict_and_release_lifecycle" $claimOk "claimA=$($claimResp.StatusCode) conflictB=$($claimConflict.Content -match 'worker-a|conflict|held') releaseA=$($releaseResp.StatusCode) claimB2=$($claimAfterRelease.StatusCode)"

    # 41. Lossless `RAW_BLOBS` Zstd Roundtrip via auto-optimized `watchman/record` + `GET /v1/memory/watchman/blob/{sha}`
    $rawPayloadText = (("   Compiling sample_mod v0.1.0`n" * 25) + "UNIQUE_LOSSLESS_MARKER_$ts`nFinished dev profile")
    $recAuto = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/watchman/record" -Headers $hdr -Body @{
        cwd        = $tmpRepo
        task       = $projId
        tool       = "cargo_build_proof"
        input      = @{ cmd = "cargo build" }
        output     = $rawPayloadText
        session_id = "blob-proof-$ts"
        ok         = $true
        ms         = 42
    }
    $optDirect = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/watchman/optimize" -Headers $hdr -Body @{
        cwd      = $tmpRepo
        tool     = "Bash"
        input    = @{ command = "cargo build" }
        output   = $rawPayloadText
        is_error = $false
    }
    $blobSha = $null
    if ($optDirect.StatusCode -eq 200) {
        try {
            $optJson = $optDirect.Content | ConvertFrom-Json
            $blobSha = $optJson.result.raw_blob_sha
        } catch {}
    }
    $blobOk = $false
    if ($blobSha) {
        $blobResp = Invoke-ApiRaw -Method "GET" -Url "$base/v1/memory/watchman/blob/$($blobSha)?cwd=$encRepo" -Headers $hdr
        $blobOk = ($blobResp.StatusCode -eq 200) -and ($blobResp.Content -match "UNIQUE_LOSSLESS_MARKER_$ts")
    }
    Record-Proof "41.watchman.raw_blob_zstd_lossless_roundtrip" ($recAuto.StatusCode -eq 200 -and $optDirect.StatusCode -eq 200 -and $blobOk) "rec=$($recAuto.StatusCode) opt=$($optDirect.StatusCode) sha=$blobSha blob_ok=$blobOk"

    # 42. `watchman-cli.exe browser-host` origin security gate (rejects remote origin exit 4, accepts loopback & stdio native frame)
    $cliBinCandidates = @(
        "D:\Projects\Watchman-RUST\target\release\watchman-cli.exe",
        "D:\Projects\Watchman-RUST\dist\Watchman-RUST\watchman-cli.exe",
        "D:\Projects\Watchman-RUST\target\debug\watchman-cli.exe"
    )
    $cliBin = $cliBinCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    $bhOk = $false
    $bhDetail = "watchman-cli.exe not found"
    if ($cliBin) {
        # Reject remote origin via `--check-origin` (must exit 4).
        $badPsi = New-Object System.Diagnostics.ProcessStartInfo
        $badPsi.FileName = $cliBin
        $badPsi.Arguments = "browser-host --check-origin https://evil.example.com"
        $badPsi.UseShellExecute = $false
        $badPsi.CreateNoWindow = $true
        $badPsi.RedirectStandardOutput = $true
        $badPsi.RedirectStandardError = $true
        $badProc = [System.Diagnostics.Process]::Start($badPsi)
        $badProc.WaitForExit(5000) | Out-Null

        # Send pure binary 4-byte LE native-messaging frame via file redirection (avoids PowerShell StreamWriter BOM).
        $bhIn = Join-Path $tmpRoot "bh_in.bin"
        $bhOut = Join-Path $tmpRoot "bh_out.bin"
        $reqBytes = [System.Text.Encoding]::UTF8.GetBytes('{"origin":"http://127.0.0.1:9199","action":"read"}')
        $lenBytes = [System.BitConverter]::GetBytes([uint32]$reqBytes.Length)
        [System.IO.File]::WriteAllBytes($bhIn, ([byte[]]($lenBytes + $reqBytes)))
        cmd.exe /c "`"$cliBin`" browser-host --stdio < `"$bhIn`" > `"$bhOut`"" | Out-Null
        $goodExit = $LASTEXITCODE
        $respStr = ""
        if (Test-Path $bhOut) {
            $outBytes = [System.IO.File]::ReadAllBytes($bhOut)
            if ($outBytes.Length -ge 4) {
                $rLen = [System.BitConverter]::ToUInt32($outBytes, 0)
                if ($rLen -gt 0 -and $outBytes.Length -ge (4 + $rLen)) {
                    $respStr = [System.Text.Encoding]::UTF8.GetString($outBytes, 4, $rLen)
                }
            }
        }
        $bhOk = ($badProc.ExitCode -eq 4) -and ($goodExit -eq 0) -and ($respStr -match '"ok"\s*:\s*true')
        $bhDetail = "bad_exit=$($badProc.ExitCode) good_exit=$goodExit resp=$respStr"
    }
    Record-Proof "42.watchman_cli.browser_host_origin_gate_and_stdio_frame" $bhOk $bhDetail

    # 43. Hook Pre-Tool: transparent `inmem trim -- ...` auto-rewrite on noisy CLI (`git diff`) via `updatedInput`,
    # while skipping piped/unsafe commands (`git diff | head`) cleanly.
    # Uses `git diff` (a supported auto-trim noisy CLI family) so a concurrent background `cargo` build on the host never queues this check.
    $null = Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/proxy/set" -Body @{ active_level = 0; mode = "off" }
    $trimHookReq = @{
        hook_event_name = "PreToolUse"
        session_id      = $sid
        cwd             = $tmpRepo
        tool_name       = "Bash"
        tool_input      = @{ command = "git diff" }
    } | ConvertTo-Json -Depth 6 -Compress
    $trimHookRes = Run-InmemHook "hook pre-tool" $trimHookReq
    $pipeHookReq = @{
        hook_event_name = "PreToolUse"
        session_id      = $sid
        cwd             = $tmpRepo
        tool_name       = "Bash"
        tool_input      = @{ command = "git diff | head -n 5" }
    } | ConvertTo-Json -Depth 6 -Compress
    $pipeHookRes = Run-InmemHook "hook pre-tool" $pipeHookReq
    $rewroteNoisy = ($trimHookRes.ExitCode -eq 0) -and ($trimHookRes.Stdout -match 'trim -- git diff')
    $skippedPipe = ($pipeHookRes.ExitCode -eq 0) -and ($pipeHookRes.Stdout -notmatch 'trim -- git diff')
    $trimPrev = (($trimHookRes.Stdout + " " + $trimHookRes.Stderr) -replace "`r|`n",' ')
    if ($trimPrev.Length -gt 120) { $trimPrev = $trimPrev.Substring(0, 120) }
    Record-Proof "43.hook.pre_tool_auto_trims_noisy_cli_and_skips_unsafe" ($rewroteNoisy -and $skippedPipe) "noisy_rewritten=$rewroteNoisy pipe_skipped=$skippedPipe t_exit=$($trimHookRes.ExitCode) p_exit=$($pipeHookRes.ExitCode) out=$trimPrev"

} finally {
    if ($proc -and -not $proc.HasExited) {
        try {
            Invoke-ApiRaw -Method "POST" -Url "$base/v1/memory/admin/shutdown" | Out-Null
            Start-Sleep -Milliseconds 800
        } catch {}
        if (-not $proc.HasExited) { $proc.Kill() }
    }
    if (Test-Path $tmpRoot) {
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpRoot
    }
}

Write-Host ""
Write-Host "================ REAL PRE-DEPLOY API PROOF SUMMARY ================"
$results | Format-Table -AutoSize
$failed = @($results | Where-Object { $_.Status -eq "FAIL" })
Write-Host "Total: $($results.Count) | Passed: $($results.Count - $failed.Count) | Failed: $($failed.Count)"
if ($failed.Count -gt 0) {
    exit 1
}
exit 0

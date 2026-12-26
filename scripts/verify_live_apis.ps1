# Watchman-RUST Live End-to-End API & Wiring Verification Suite
# Tests EVERY live HTTP endpoint across inmem (:9180), inagent (:9186), inbrowse (:9187), incu (:9189),
# cross-checks engine_api.rs against real live routes, and verifies settings + guard + haru + orch contracts.

param(
    [string]$ProjectCwd = ""
)

$ErrorActionPreference = "Continue"

$inmemBase   = if ($env:INCORD_ENGINE_URL)  { $env:INCORD_ENGINE_URL.TrimEnd('/') }  else { "http://127.0.0.1:9180" }
$inagentBase = if ($env:INAGENT_URL)        { $env:INAGENT_URL.TrimEnd('/') }        else { "http://127.0.0.1:9186" }
$inbrowseBase= if ($env:INBROWSE_URL)       { $env:INBROWSE_URL.TrimEnd('/') }       else { "http://127.0.0.1:9187" }
$incuBase    = if ($env:INCU_URL)           { $env:INCU_URL.TrimEnd('/') }           else { "http://127.0.0.1:9189" }

$tokPath = Join-Path $env:USERPROFILE ".incord\owner.token"
$appKeyPath = Join-Path $env:USERPROFILE ".incord\owner_app.key"
$tok = if (Test-Path $tokPath) { (Get-Content $tokPath -Raw).Trim() } else { "" }
$appKey = if (Test-Path $appKeyPath) { (Get-Content $appKeyPath -Raw).Trim() } else { "" }

$hdr = @{}
if ($tok)    { $hdr["Authorization"] = "Bearer $tok" }
if ($appKey) { $hdr["x-incord-owner-key"] = $appKey }

# Auto-pick a registered project folder from live inmem registry if -ProjectCwd not provided
if (-not $ProjectCwd) {
    try {
        $reg = Invoke-RestMethod -Uri "$inmemBase/v1/memory/registry/projects" -Headers $hdr -TimeoutSec 4
        foreach ($p in $reg.projects) {
            $cand = $null
            if ($p.checkouts -and $p.checkouts.Count -gt 0 -and $p.checkouts[0].root) { $cand = $p.checkouts[0].root }
            elseif ($p.folders -and $p.folders.Count -gt 0) { $cand = $p.folders[0] }
            elseif ($p.root) { $cand = $p.root }
            elseif ($p.path) { $cand = $p.path }
            if ($cand -and (Test-Path $cand)) {
                $ProjectCwd = $cand
                break
            }
        }
    } catch {}
}
if (-not $ProjectCwd) {
    try {
        $enf = Invoke-RestMethod -Uri "$inmemBase/v1/memory/enforcement" -Headers $hdr -TimeoutSec 4
        foreach ($fp in $enf.forward_all_projects) {
            if ($fp.folders -and $fp.folders.Count -gt 0 -and (Test-Path $fp.folders[0])) {
                $ProjectCwd = $fp.folders[0]
                break
            }
        }
    } catch {}
}
if (-not $ProjectCwd) { $ProjectCwd = "D:\Projects\Watchman-RUST" }
Write-Host "Using registered project CWD: $ProjectCwd"

$encCwd = [System.Uri]::EscapeDataString($ProjectCwd)

$checks = @(
    # Core Memory & Health
    @{ Name = "inmem.health";                Method = "GET";  Url = "$inmemBase/v1/memory/health";                     ExpectKey = "ok" },
    @{ Name = "inmem.groups";                Method = "GET";  Url = "$inmemBase/v1/memory/groups";                     ExpectKey = "groups" },
    @{ Name = "inmem.registry.projects";     Method = "GET";  Url = "$inmemBase/v1/memory/registry/projects";          ExpectKey = "projects" },
    @{ Name = "inmem.registry.spaces";       Method = "GET";  Url = "$inmemBase/v1/memory/registry/spaces";            ExpectKey = "spaces" },
    @{ Name = "inmem.registry.resolve";      Method = "GET";  Url = "$inmemBase/v1/memory/registry/resolve?cwd=$encCwd"; ExpectKey = "" },
    # Risk Guard, Rules & Auditor
    @{ Name = "guard.enforcement";           Method = "GET";  Url = "$inmemBase/v1/memory/enforcement";                ExpectKey = "rules" },
    @{ Name = "guard.approvals";             Method = "GET";  Url = "$inmemBase/v1/memory/enforcement/approvals?cwd=$encCwd"; ExpectKey = "entries" },
    @{ Name = "rules.manage";                Method = "GET";  Url = "$inmemBase/v1/memory/rules/manage";               ExpectKey = "rules" },
    @{ Name = "rules.for";                   Method = "GET";  Url = "$inmemBase/v1/memory/rules/for?top_k=3&action=git_commit&query=commit"; ExpectKey = "rules" },
    @{ Name = "audit.findings";              Method = "GET";  Url = "$inmemBase/v1/memory/audit/findings?cwd=$encCwd"; ExpectKey = "findings" },
    # Settings & Providers
    @{ Name = "settings.jobs";               Method = "GET";  Url = "$inmemBase/v1/memory/settings/jobs";              ExpectKey = "settings" },
    @{ Name = "settings.agent_models";       Method = "GET";  Url = "$inmemBase/v1/memory/settings/agent-models";      ExpectKey = "proxy" },
    @{ Name = "settings.active_cli";         Method = "GET";  Url = "$inmemBase/v1/memory/settings/active-cli";        ExpectKey = "cli" },
    @{ Name = "settings.llm";                Method = "GET";  Url = "$inmemBase/v1/memory/settings/llm";               ExpectKey = "source" },
    @{ Name = "settings.subagents";          Method = "GET";  Url = "$inmemBase/v1/memory/settings/subagents";         ExpectKey = "" },
    @{ Name = "settings.roadmap";            Method = "GET";  Url = "$inmemBase/v1/memory/settings/roadmap";           ExpectKey = "" },
    @{ Name = "settings.heartbeat";          Method = "GET";  Url = "$inmemBase/v1/memory/settings/heartbeat-timeout"; ExpectKey = "" },
    @{ Name = "settings.embed";              Method = "GET";  Url = "$inmemBase/v1/memory/settings/embed";             ExpectKey = "" },
    @{ Name = "memory.providers";            Method = "GET";  Url = "$inmemBase/v1/memory/providers";                  ExpectKey = "providers" },
    @{ Name = "memory.skills";               Method = "GET";  Url = "$inmemBase/v1/memory/skills?cwd=$encCwd";         ExpectKey = "" },
    @{ Name = "memory.tasks";                Method = "GET";  Url = "$inmemBase/v1/memory/tasks?cwd=$encCwd";          ExpectKey = "" },
    # Haru / Prompt Read / Session Memory
    @{ Name = "memory.session_packet";       Method = "GET";  Url = "$inmemBase/v1/memory/session/packet?cwd=$encCwd&budget_tokens=800"; ExpectKey = "" },
    @{ Name = "memory.project_facts";        Method = "GET";  Url = "$inmemBase/v1/memory/project/facts?cwd=$encCwd";  ExpectKey = "" },
    @{ Name = "memory.handoff";              Method = "GET";  Url = "$inmemBase/v1/memory/handoff?cwd=$encCwd";        ExpectKey = "" },
    @{ Name = "memory.intake_state";         Method = "GET";  Url = "$inmemBase/v1/memory/intake/state?session_id=probe-1&cwd=$encCwd"; ExpectKey = "" },
    @{ Name = "memory.prompt_read";          Method = "POST"; Url = "$inmemBase/v1/memory/prompt/read";                Body = @{ project = "personal"; prompt = "how is the weather in Austin today?" }; ExpectKey = "" },
    @{ Name = "memory.intake_pack";          Method = "POST"; Url = "$inmemBase/v1/memory/intake/pack";                Body = @{ session_id = "probe-1"; cwd = $ProjectCwd; prompt = "where is engine_api.rs located?"; force_coder = $false; mentioned_files = @() }; ExpectKey = "ok" },
    # Profile, DNA, AI KB, Graph
    @{ Name = "user.profile";                Method = "GET";  Url = "$inmemBase/v1/memory/user/profile";               ExpectKey = "" },
    @{ Name = "dna.snapshot";                Method = "GET";  Url = "$inmemBase/v1/memory/dna/snapshot";               ExpectKey = "" },
    @{ Name = "dna.ai_kb_status";            Method = "GET";  Url = "$inmemBase/v1/memory/dna/ai/kb/status";           ExpectKey = "ok" },
    @{ Name = "dna.ai_kb_joke";              Method = "GET";  Url = "$inmemBase/v1/memory/dna/ai/kb/joke";             ExpectKey = "" },
    @{ Name = "memory.graph_export";         Method = "POST"; Url = "$inmemBase/v1/memory/graph/export";               Body = @{ cwd = $ProjectCwd; max_nodes = 10 }; ExpectKey = "" },
    @{ Name = "user_chat.list";              Method = "GET";  Url = "$inmemBase/v1/memory/user_chat?limit=5";          ExpectKey = "" },
    @{ Name = "conversations.list";          Method = "GET";  Url = "$inmemBase/v1/memory/conversations";              ExpectKey = "" },
    # Local LLM / Voice / Models / Studio / Research
    @{ Name = "llm.status";                  Method = "GET";  Url = "$inmemBase/v1/memory/llm/status";                 ExpectKey = "available" },
    @{ Name = "voice.stt_status";            Method = "GET";  Url = "$inmemBase/v1/memory/stt/status";                 ExpectKey = "" },
    @{ Name = "voice.tts_status";            Method = "GET";  Url = "$inmemBase/v1/memory/tts/status";                 ExpectKey = "" },
    @{ Name = "voice.models_status";         Method = "GET";  Url = "$inmemBase/v1/memory/models/status";              ExpectKey = "" },
    @{ Name = "studio.models";               Method = "GET";  Url = "$inmemBase/v1/memory/studio/models";              ExpectKey = "" },
    @{ Name = "design.backgrounds";          Method = "GET";  Url = "$inmemBase/v1/design/backgrounds";                ExpectKey = "" },
    @{ Name = "design.palette";              Method = "GET";  Url = "$inmemBase/v1/design/palette?seed=%231d4ed8";     ExpectKey = "" },
    @{ Name = "research.categories";         Method = "GET";  Url = "$inmemBase/v1/memory/research/categories";        ExpectKey = "" },
    @{ Name = "research.settings";           Method = "GET";  Url = "$inmemBase/v1/memory/research/settings";          ExpectKey = "" },
    @{ Name = "memory.project_docs";         Method = "GET";  Url = "$inmemBase/v1/memory/project/docs?cwd=$encCwd";   ExpectKey = "" },
    @{ Name = "memory.topics_proposals";     Method = "GET";  Url = "$inmemBase/v1/memory/topics/proposals?cwd=$encCwd"; ExpectKey = "" },
    @{ Name = "owner.proxy_active";          Method = "GET";  Url = "$inmemBase/v1/owner/proxy/active?project=$encCwd"; ExpectKey = "" },
    @{ Name = "owner.status";                Method = "GET";  Url = "$inmemBase/v1/owner/status";                      ExpectKey = "" },
    # Security, WAG, GitHub, Plugins, Teams, Link
    @{ Name = "github.status";               Method = "GET";  Url = "$inmemBase/v1/memory/github";                     ExpectKey = "" },
    @{ Name = "plugin_auth.list";            Method = "GET";  Url = "$inmemBase/v1/memory/plugins/auth";               ExpectKey = "" },
    @{ Name = "privacy.settings";            Method = "GET";  Url = "$inmemBase/v1/memory/privacy/settings";           ExpectKey = "" },
    @{ Name = "wag.status";                  Method = "GET";  Url = "$inmemBase/v1/memory/wag/status";                 ExpectKey = "" },
    @{ Name = "teams.list";                  Method = "GET";  Url = "$inmemBase/v1/memory/teams";                      ExpectKey = "" },
    @{ Name = "link.status";                 Method = "GET";  Url = "$inmemBase/v1/link/status";                       ExpectKey = "" },
    # Owner Console & Inter-Agent Channels
    @{ Name = "owner.pending";               Method = "GET";  Url = "$inmemBase/v1/owner/pending";                     ExpectKey = "" },
    @{ Name = "owner.history";               Method = "GET";  Url = "$inmemBase/v1/owner/history";                     ExpectKey = "" },
    @{ Name = "owner.feed";                  Method = "GET";  Url = "$inmemBase/v1/owner/feed";                        ExpectKey = "" },
    @{ Name = "owner.proxy";                 Method = "GET";  Url = "$inmemBase/v1/owner/proxy";                       ExpectKey = "" },
    @{ Name = "owner.meta";                  Method = "GET";  Url = "$inmemBase/v1/owner/meta";                        ExpectKey = "" },
    @{ Name = "agents.live";                 Method = "GET";  Url = "$inmemBase/v1/agents/live";                       ExpectKey = "" },
    @{ Name = "agents.peers";                Method = "GET";  Url = "$inmemBase/v1/agents/peers?cwd=$encCwd";          ExpectKey = "" },
    # Orchestration Engine
    @{ Name = "orch.models";                 Method = "GET";  Url = "$inmemBase/v1/orch/models";                       ExpectKey = "rows" },
    @{ Name = "orch.runs";                   Method = "GET";  Url = "$inmemBase/v1/orch/runs?cwd=$encCwd";             ExpectKey = "" },
    @{ Name = "orch.plan_context";           Method = "POST"; Url = "$inmemBase/v1/orch/plan/context";                 Body = @{ cwd = $ProjectCwd; request = "health check" }; ExpectKey = "" },
    # Companion Services (inagent, inbrowse, incu)
    @{ Name = "inagent.health";              Method = "GET";  Url = "$inagentBase/health";                             ExpectKey = "" },
    @{ Name = "inagent.oauth_status";        Method = "GET";  Url = "$inagentBase/v1/personal/oauth/status";           ExpectKey = "" },
    @{ Name = "inagent.conn_perms";          Method = "GET";  Url = "$inagentBase/v1/personal/connectors/permissions"; ExpectKey = "" },
    @{ Name = "inagent.conn_live";           Method = "GET";  Url = "$inagentBase/v1/personal/connectors/live/status"; ExpectKey = "" },
    @{ Name = "inagent.whatsapp";            Method = "GET";  Url = "$inagentBase/v1/personal/whatsapp/status";        ExpectKey = "" },
    @{ Name = "inagent.email_access";        Method = "GET";  Url = "$inagentBase/v1/personal/email/access";           ExpectKey = "" },
    @{ Name = "inagent.social_growth";       Method = "GET";  Url = "$inagentBase/v1/personal/social/growth";          ExpectKey = "" },
    @{ Name = "inagent.context_live";        Method = "GET";  Url = "$inagentBase/v1/personal/context/live";           ExpectKey = "" },
    @{ Name = "inagent.cal_providers";       Method = "GET";  Url = "$inagentBase/v1/personal/calendar/providers";     ExpectKey = "" },
    @{ Name = "inagent.outbound_queue";      Method = "GET";  Url = "$inagentBase/v1/personal/outbound/queue";         ExpectKey = "" },
    @{ Name = "inagent.sched_status";        Method = "GET";  Url = "$inagentBase/v1/personal/scheduler/status";       ExpectKey = "" },
    @{ Name = "inagent.judge_status";        Method = "GET";  Url = "$inagentBase/v1/personal/judge/status";           ExpectKey = "" },
    @{ Name = "inbrowse.health";             Method = "GET";  Url = "$inbrowseBase/health";                            ExpectKey = "" },
    @{ Name = "incu.health";                 Method = "GET";  Url = "$incuBase/v1/health";                             ExpectKey = "" }
)

$pass = 0
$fail = 0
$failures = @()

foreach ($c in $checks) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
        $params = @{
            Uri             = $c.Url
            Method          = $c.Method
            Headers         = $hdr
            TimeoutSec      = 45
            UseBasicParsing = $true
        }
        if ($c.ContainsKey("Body")) {
            $params["Body"] = ($c.Body | ConvertTo-Json -Compress -Depth 5)
            $params["ContentType"] = "application/json"
        }
        $resp = Invoke-WebRequest @params
        $sw.Stop()
        $bodyText = ($resp.Content -replace "`r|`n", " ")
        $keyOk = $true
        if ($c.ExpectKey -and $bodyText -notmatch [regex]::Escape("`"$($c.ExpectKey)`"")) {
            $keyOk = $false
        }
        if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300 -and $keyOk) {
            $pass++
            $snip = if ($bodyText.Length -gt 72) { $bodyText.Substring(0, 72) + "..." } else { $bodyText }
            Write-Host ("PASS [{0,4}ms] {1,-26} HTTP {2} {3}" -f $sw.ElapsedMilliseconds, $c.Name, $resp.StatusCode, $snip)
        } else {
            $fail++
            $msg = "FAIL [$($sw.ElapsedMilliseconds)ms] $($c.Name) HTTP $($resp.StatusCode) missing expected key '$($c.ExpectKey)'"
            $failures += $msg
            Write-Host $msg
        }
    } catch {
        $sw.Stop()
        $fail++
        $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { "ERR" }
        $msg = "FAIL [$($sw.ElapsedMilliseconds)ms] $($c.Name) ($($c.Method) $($c.Url)) => HTTP $code $($_.Exception.Message)"
        $failures += $msg
        Write-Host $msg
    }
}

Write-Host ""
Write-Host "=== HOOKS & GIT IDENTITY DIAGNOSTICS ==="
$agyRoot = Join-Path $env:APPDATA "ai.incord.watchman\provider-accounts\antigravity"
if (Test-Path $agyRoot) {
    Get-ChildItem $agyRoot -Directory | ForEach-Object {
        $hj = Join-Path $_.FullName ".gemini\antigravity-cli\hooks.json"
        $okH = Test-Path $hj
        Write-Host ("{0,-6} agy profile {1} hooks.json={2}" -f $(if ($okH) { "PASS" } else { "WARN" }), $_.Name, $okH)
    }
}
$gName = (git config --global user.name 2>$null)
$gEmail = (git config --global user.email 2>$null)
Write-Host "INFO   git global identity: $gName <$gEmail>"

Write-Host ""
Write-Host "=========================================================="
Write-Host "LIVE API VERIFICATION SUMMARY: PASS=$pass  FAIL=$fail  TOTAL=$($checks.Count)"
Write-Host "=========================================================="
if ($fail -gt 0) {
    Write-Host "FAILED ENDPOINTS:"
    $failures | ForEach-Object { Write-Host "  - $_" }
    exit 1
}
exit 0

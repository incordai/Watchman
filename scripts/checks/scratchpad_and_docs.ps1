# Watchman-RUST deterministic integrity check for project docs, .incord scratchpad/layout/watch
# integrations, zero-unsafe UI/kit/term/browser/desktop ban, and <2000-line file ceiling.

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$failures = @()

# 1. Required project docs + ## Index header check
$requiredDocs = @(
    "PRD.md",
    "ROADMAP.md",
    "ASSUMPTIONS.md",
    "ARCHITECTURE.md",
    "DESIGN.md",
    "PROCESS.md",
    "VERIFICATION.md",
    "SECURITY.md",
    "CONVENTIONS.md",
    "RUNBOOK.md"
)
foreach ($doc in $requiredDocs) {
    $p = Join-Path $root "docs\$doc"
    if (-not (Test-Path $p)) {
        $failures += "Missing required doc: docs/$doc"
        continue
    }
    $txt = Get-Content $p -Raw
    if ($txt -notmatch '(?m)^## Index\s*$') {
        $failures += "docs/$doc is missing required '## Index' heading"
    }
    if ($txt -match '\[NEEDS CLARIFICATION') {
        $failures += "docs/$doc still contains [NEEDS CLARIFICATION] placeholder"
    }
}

# 2. README.md must exist and reference docs/
$readmePath = Join-Path $root "README.md"
if (-not (Test-Path $readmePath)) {
    $failures += "Missing root README.md"
} else {
    $readme = Get-Content $readmePath -Raw
    if ($readme -notmatch 'docs/PRD\.md') {
        $failures += "README.md does not link to docs/PRD.md"
    }
}

# 3. .incord governance & scratchpad workspace directories
foreach ($rel in @(".incord\layout.toml", ".incord\watch.toml")) {
    if (-not (Test-Path (Join-Path $root $rel))) {
        $failures += "Missing required Incord file: $rel"
    }
}
$watchTxt = Get-Content (Join-Path $root ".incord\watch.toml") -Raw -ErrorAction SilentlyContinue
if ($watchTxt -and ($watchTxt -notmatch '# BEGIN INSI WATCH MODULE' -or $watchTxt -notmatch '# END INSI WATCH MODULE')) {
    $failures += ".incord/watch.toml is missing the INSI WATCH MODULE markers"
}
# Ensure ephemeral/gitignored .incord workspace directories exist in fresh clones (CI / Insi observe trees).
foreach ($dir in @(".incord\plans", ".incord\handoffs", ".incord\worktrees", ".incord\temp")) {
    $dp = Join-Path $root $dir
    if (-not (Test-Path $dp)) {
        New-Item -ItemType Directory -Path $dp -Force | Out-Null
    }
    if (-not (Test-Path $dp)) {
        $failures += "Could not ensure .incord workspace directory: $dir"
    }
}

# 4. Zero unsafe blocks in UI / kit / term / browser / desktop crates
$forbidUnsafeDirs = @(
    "crates\watchman-theme\src",
    "crates\watchman-icons\src",
    "crates\watchman-kit\src",
    "crates\watchman-term\src",
    "crates\watchman-browser\src",
    "crates\watchman-ui\src",
    "apps\watchman-desktop\src"
)
foreach ($d in $forbidUnsafeDirs) {
    $full = Join-Path $root $d
    if (-not (Test-Path $full)) { continue }
    $hits = Select-String -Path (Get-ChildItem $full -Recurse -Filter "*.rs").FullName -Pattern '\bunsafe\s*\{' -ErrorAction SilentlyContinue
    foreach ($h in $hits) {
        $failures += "Forbidden unsafe block in $($h.Path):$($h.LineNumber)"
    }
}

# 5. Strict < 2000 lines per Rust source file
Get-ChildItem (Join-Path $root "crates"), (Join-Path $root "apps") -Recurse -Filter "*.rs" | ForEach-Object {
    $n = (Get-Content $_.FullName).Count
    if ($n -ge 2000) {
        $failures += "File exceeds 2000-line ceiling ($n lines): $($_.FullName)"
    }
}

if ($failures.Count -gt 0) {
    Write-Host "WATCHMAN DOCS / SCRATCHPAD / INVARIANT CHECK FAILED ($($failures.Count) issue(s)):"
    $failures | ForEach-Object { Write-Host "  - $_" }
    exit 1
}

Write-Host "PASS: all 10 docs/*.md, README.md, .incord/{layout.toml,watch.toml,plans,handoffs,worktrees,temp}, 0 unsafe, and <2000-line invariants verified."
exit 0

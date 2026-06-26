##############################################################################
#  package-release.ps1  -  QA Agent Platform  -  Hardened Release Packager
#  Version: 2.0  |  2026-06-22
#
#  RUNS ON YOUR (VENDOR) MACHINE - never on the customer's machine.
#  Produces a single, fully self-contained .zip the customer installs in
#  ONE CLICK with zero compilation, zero npm install, zero downloads.
#
#  Usage:
#    .\package-release.ps1                 # FULL hardened package (default, recommended)
#    .\package-release.ps1 -Slim           # source-shipping dev package (NOT for customers)
#    .\package-release.ps1 -NoBrowsers     # hardened but exclude bundled browsers
#
#  What the FULL (default) package contains:
#    - dist/                OBFUSCATED compiled JS only (NO TypeScript source)
#    - node_modules/        pre-installed (customer never runs npm install)
#    - .playwright-browsers/ pre-downloaded Chromium+Firefox+WebKit (no exe download)
#    - docs/, customer-facing scripts, .env.example, iis-site, playwright configs
#    - NO src/, NO data/, NO .env, NO dev license, NO dev users
#
#  Output:
#    releases\qa-agent-platform-v<version>-full.zip
##############################################################################

param(
    [switch]$Slim,        # ship readable src/ + force client to build (legacy/dev only)
    [switch]$NoBrowsers,  # hardened, but don't bundle browsers (customer must install)
    [switch]$SkipBuild    # reuse existing dist/ without rebuilding (faster iteration)
)

$ErrorActionPreference = "Stop"
$ProgressPreference    = "SilentlyContinue"

function Info  { param($m) Write-Host "  $m" -ForegroundColor Cyan }
function Ok    { param($m) Write-Host "  [OK]  $m" -ForegroundColor Green }
function Warn  { param($m) Write-Host "  [!]   $m" -ForegroundColor Yellow }
function Fail  { param($m) Write-Host "  [ERR] $m" -ForegroundColor Red; exit 1 }
function Step  { param($n,$m) Write-Host "`n[$n] $m" -ForegroundColor White }
function Banner {
    param($m)
    $line = "=" * 62
    Write-Host "`n$line" -ForegroundColor Cyan
    Write-Host "  $m" -ForegroundColor Cyan
    Write-Host "$line`n" -ForegroundColor Cyan
}

Banner "QA Agent Platform - Hardened Release Packager v2.0"

# -- Paths ---------------------------------------------------------------------
$SCRIPT_DIR   = Split-Path -Parent $MyInvocation.MyCommand.Path
$PROJECT_DIR  = Split-Path -Parent $SCRIPT_DIR
$RELEASES_DIR = Join-Path $PROJECT_DIR "releases"

# -- Version -------------------------------------------------------------------
$pkgJson = Join-Path $PROJECT_DIR "package.json"
if (-not (Test-Path $pkgJson)) { Fail "package.json not found at $PROJECT_DIR" }
$version = (Get-Content $pkgJson -Raw | ConvertFrom-Json).version
if (-not $version) { Fail "Could not read version from package.json" }

$MODE = if ($Slim) { "slim" } else { "full" }
$ZIP_NAME = "qa-agent-platform-v$version-$MODE.zip"
$ZIP_PATH = Join-Path $RELEASES_DIR $ZIP_NAME
# Stage on the SAME drive as the project (never %TEMP%, which may be a small/full
# system drive like C:). Override with QA_STAGE_DIR if you want a specific location.
$STAGE_DIR = if ($env:QA_STAGE_DIR) { $env:QA_STAGE_DIR } else { Join-Path (Split-Path -Parent $PROJECT_DIR) "qa-release-stage" }

Info "Version  : $version"
Info "Mode     : $MODE  $(if ($Slim) { '(SOURCE shipped - dev/legacy only, NOT hardened)' } else { '(HARDENED - obfuscated dist, no source)' })"
Info "Browsers : $(if ($NoBrowsers) { 'EXCLUDED' } else { 'BUNDLED' })"
Info "Output   : $ZIP_PATH"
Write-Host ""

##############################################################################
# [1] Fresh build (tsc + frontend concat)  - unless -SkipBuild
##############################################################################
Step 1 "Building TypeScript + frontend modules..."
Set-Location $PROJECT_DIR

if ($SkipBuild) {
    if (-not (Test-Path (Join-Path $PROJECT_DIR "dist\ui\server.js"))) {
        Fail "-SkipBuild set but dist/ui/server.js missing. Remove -SkipBuild to build."
    }
    Ok "Skipped build (using existing dist/)."
} else {
    npm run build 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "TypeScript build failed. Fix errors before packaging." }
    npm run build:js 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "Frontend module build (build:js) failed." }
    Ok "Build complete (dist/ + modules.js refreshed)."
}

##############################################################################
# [2] Clean staging
##############################################################################
Step 2 "Preparing clean staging directory..."
if (Test-Path $STAGE_DIR) { Remove-Item $STAGE_DIR -Recurse -Force }
New-Item -ItemType Directory -Path $STAGE_DIR -Force | Out-Null
Ok "Staging ready: $STAGE_DIR"

##############################################################################
# [3] Copy whitelisted items into staging
##############################################################################
Step 3 "Copying release files..."

# Customer-facing scripts only (vendor/dev scripts excluded)
$SCRIPTS_EXCLUDE = @(
    "concat-modules.js", "do-extract.js", "extract-routes.ts", "promote.js",
    "split-routes.js", "obfuscate-dist.js", "package-release.ps1",
    "seed-internal-license.ts", "seed-visual-baselines.js",
    "_merge-new-aliases.NOSCAN.js", "_seed-aliases.NOSCAN.js"
)

if ($Slim) {
    # Legacy/dev: ship source, client compiles. NOT hardened.
    $INCLUDE_TOP = @("src", "tools", "docs", "scripts", "package.json",
        "package-lock.json", "tsconfig.json", "playwright.config.ts",
        "playwright.api-testing.config.ts", ".env.example", "iis-site", "setup-iis.ps1",
        "recorder-extension")
} else {
    # Hardened: ship compiled dist only (obfuscated in step 4). No src, no tsconfig.
    # IIS setup ships as scripts/setup-iis.ps1 (parameterized) - NOT the dev-hardcoded
    # root setup-iis.ps1 or iis-site/ (those are excluded).
    # recorder-extension = the Chrome "load unpacked" recorder (browser-side JS, no
    # hardening concern - extensions are always client-visible).
    $INCLUDE_TOP = @("dist", "docs", "scripts", "package.json",
        "package-lock.json", "playwright.config.ts",
        "playwright.api-testing.config.ts", ".env.example", "recorder-extension")
}

foreach ($item in $INCLUDE_TOP) {
    $src  = Join-Path $PROJECT_DIR $item
    $dest = Join-Path $STAGE_DIR   $item
    if (-not (Test-Path $src)) { Warn "Skipping '$item' (not found)"; continue }

    $entry = Get-Item $src -Force
    if ($entry.PSIsContainer) {
        if ($item -eq "scripts") {
            New-Item -ItemType Directory -Path $dest -Force | Out-Null
            Get-ChildItem $src | Where-Object { $SCRIPTS_EXCLUDE -notcontains $_.Name } | ForEach-Object {
                Copy-Item $_.FullName (Join-Path $dest $_.Name) -Force
            }
            Info "Copied scripts/ (vendor scripts excluded)"
            continue
        }
        Copy-Item $src $dest -Recurse -Force
        Info "Copied $item/"
    } else {
        Copy-Item $src $dest -Force
        Info "Copied $item"
    }
}

# Always ship an empty tests/codegen skeleton (server writes generated specs here)
New-Item -ItemType Directory -Path (Join-Path $STAGE_DIR "tests\codegen") -Force | Out-Null
"" | Out-File -FilePath (Join-Path $STAGE_DIR "tests\codegen\.gitkeep") -Encoding ASCII

##############################################################################
# [4] Harden - obfuscate the STAGED dist (dev dist stays untouched)
##############################################################################
Step 4 "Hardening (obfuscating staged dist)..."
if ($Slim) {
    Warn "Slim mode ships readable source - NO obfuscation. Do not give this to customers."
} else {
    $stagedDist = Join-Path $STAGE_DIR "dist"
    if (-not (Test-Path $stagedDist)) { Fail "Staged dist missing - cannot harden." }
    node (Join-Path $PROJECT_DIR "scripts\obfuscate-dist.js") --src $stagedDist
    if ($LASTEXITCODE -ne 0) { Fail "Obfuscation failed. DO NOT SHIP. See errors above." }
    Ok "Staged dist obfuscated (source maps + .d.ts stripped)."
}

##############################################################################
# [4b] Bundle runtime ASSETS (static + data) into the package
#
# tsc only emits .js from .ts - it never copies static assets. The compiled
# server reads:
#   - __dirname-relative:  PUBLIC_DIR = dist/ui/public  (index.html, css, frontend js, trace-viewer)
#   - cwd-relative:        path.resolve('src/data/keywords.json')  (admin.routes, nl.routes)
# So we (a) mirror every non-TS asset from src/ into the staged dist/ tree, and
# (b) place keywords.json at <pkgroot>/src/data/ to satisfy the cwd-relative reads.
# NOTE: frontend public/*.js are copied AFTER obfuscation - they run in the
# browser and must NOT be node-obfuscated.
##############################################################################
if (-not $Slim) {
    Step "4b" "Bundling runtime assets (static + data)..."
    $srcRoot   = Join-Path $PROJECT_DIR "src"
    $stageDist = Join-Path $STAGE_DIR "dist"
    $assetCount = 0
    Get-ChildItem $srcRoot -Recurse -File | Where-Object {
        $_.Extension -notin '.ts', '.tsx' -and
        $_.FullName -notmatch '\\__tests__\\' -and
        $_.Name -notlike '*.backup' -and $_.Name -notlike '*-backup' -and
        $_.Name -notlike '*.rar' -and $_.Name -notlike '*.map'
    } | ForEach-Object {
        $rel  = $_.FullName.Substring($srcRoot.Length + 1)
        $dest = Join-Path $stageDist $rel
        New-Item -ItemType Directory -Path (Split-Path $dest) -Force | Out-Null
        Copy-Item $_.FullName $dest -Force
        $assetCount++
    }
    Ok "Mirrored $assetCount static/data assets from src/ into dist/."

    # Satisfy the two cwd-relative reads of 'src/data/keywords.json' (data only, no source).
    $kwSrc  = Join-Path $srcRoot "data\keywords.json"
    if (-not (Test-Path $kwSrc)) { Fail "src\data\keywords.json not found - cannot bundle keyword data." }
    $kwDest = Join-Path $STAGE_DIR "src\data\keywords.json"
    New-Item -ItemType Directory -Path (Split-Path $kwDest) -Force | Out-Null
    Copy-Item $kwSrc $kwDest -Force
    Ok "Shipped keyword data at src\data\keywords.json (cwd-relative reads)."
}

##############################################################################
# [5] Bundle node_modules (customer never runs npm install)
##############################################################################
Step 5 "Bundling node_modules..."
if ($Slim) {
    Warn "Slim mode: node_modules NOT bundled (customer runs npm install)."
} else {
    $srcModules  = Join-Path $PROJECT_DIR "node_modules"
    $destModules = Join-Path $STAGE_DIR   "node_modules"
    if (-not (Test-Path $srcModules)) { Fail "node_modules not found. Run npm install in the project first." }
    Info "Copying node_modules via robocopy (this takes a minute)..."
    # robocopy: /E recurse incl empty, /NFL /NDL /NJH /NJS quiet, /MT multithread
    robocopy $srcModules $destModules /E /NFL /NDL /NJH /NJS /NP /MT:16 | Out-Null
    # robocopy exit codes 0-7 are success; >=8 is failure
    if ($LASTEXITCODE -ge 8) { Fail "robocopy of node_modules failed (code $LASTEXITCODE)." }
    $modSizeMB = [math]::Round((Get-ChildItem $destModules -Recurse -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum / 1MB, 0)
    Ok "node_modules bundled ($modSizeMB MB)."
}

##############################################################################
# [6] Bundle Playwright browsers (no exe download on customer machine)
##############################################################################
Step 6 "Bundling Playwright browsers..."
if ($NoBrowsers -or $Slim) {
    Warn "Browsers NOT bundled - customer machine must run 'npx playwright install'."
} else {
    $devBrowsers = Join-Path $PROJECT_DIR ".playwright-browsers"
    if (-not (Test-Path $devBrowsers)) {
        Fail "No .playwright-browsers at $devBrowsers. Run: `$env:PLAYWRIGHT_BROWSERS_PATH='$devBrowsers'; npx playwright install chromium firefox webkit"
    }
    $destBrowsers = Join-Path $STAGE_DIR ".playwright-browsers"
    Info "Copying browsers via robocopy..."
    robocopy $devBrowsers $destBrowsers /E /NFL /NDL /NJH /NJS /NP /MT:16 | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail "robocopy of browsers failed (code $LASTEXITCODE)." }
    $brSizeMB = [math]::Round((Get-ChildItem $destBrowsers -Recurse -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum / 1MB, 0)
    Ok "Browsers bundled ($brSizeMB MB) - zero downloads on customer machine."
}

##############################################################################
# [7] Safety checks - no dev artifacts may leak
##############################################################################
Step 7 "Running safety checks..."

# These must NEVER be in any package (dev data, secrets, dev tooling)
$BLOCKED = @(".env", "data", "results", "test-results", "logs", ".git",
             ".claude", ".gemini", ".kiro", "debug-runs", "screenshots",
             "CLAUDE.md", "AGENTS.md", "GEMINI.md")

$leaks = @()
foreach ($b in $BLOCKED) {
    if (Test-Path (Join-Path $STAGE_DIR $b)) { $leaks += $b }
}
if ($leaks.Count -gt 0) {
    Fail "SAFETY CHECK FAILED - leaked into package: $($leaks -join ', '). Aborting."
}

# No dev license anywhere
if (Test-Path (Join-Path $STAGE_DIR "data\license.json")) { Fail "Dev license leaked. Aborting." }

# CRITICAL: the vendor RSA PRIVATE key must NEVER ship. If it leaked, anyone could
# forge licenses. Block the tools/ dir and any *private*.pem anywhere in the package.
if (Test-Path (Join-Path $STAGE_DIR "tools")) { Fail "tools/ (vendor key + license generator) leaked into package. Aborting." }
$keyLeak = Get-ChildItem $STAGE_DIR -Recurse -Include "*private*.pem","vendor-private.pem","*.key" -ErrorAction SilentlyContinue |
           Where-Object { $_.FullName -notmatch '\\node_modules\\' } | Select-Object -First 1
if ($keyLeak) { Fail "PRIVATE KEY LEAK: $($keyLeak.FullName) - vendor private key must never ship. Aborting." }

# Hardened package must contain NO OWN TypeScript SOURCE. Scope: exclude
# node_modules (deps legitimately ship .d.ts/.ts) and .d.ts declarations.
# The only .ts allowed in our tree are the two playwright config files.
if (-not $Slim) {
    $tsLeak = Get-ChildItem $STAGE_DIR -Recurse -Filter *.ts -ErrorAction SilentlyContinue |
              Where-Object {
                  $_.FullName -notmatch '\\node_modules\\' -and
                  $_.Name -notlike '*.d.ts' -and
                  $_.Name -notlike 'playwright*.config.ts'
              } | Select-Object -First 1
    if ($tsLeak) { Fail "SOURCE LEAK: $($tsLeak.FullName) - hardened package must not ship .ts source. Aborting." }
    # Staged src/ (if present) may contain ONLY data assets - no logic
    $srcStage = Join-Path $STAGE_DIR "src"
    if (Test-Path $srcStage) {
        $badSrc = Get-ChildItem $srcStage -Recurse -File | Where-Object { $_.FullName -notmatch '\\data\\' } | Select-Object -First 1
        if ($badSrc) { Fail "Staged src/ contains non-data file: $($badSrc.FullName). Only src\data\* allowed. Aborting." }
    }
}

# Hardened package must have NO .ts files in dist (proves obfuscation/strip worked)
if (-not $Slim) {
    $tsLeak = Get-ChildItem (Join-Path $STAGE_DIR "dist") -Recurse -Include "*.ts","*.js.map" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($tsLeak) { Fail "Hardened dist still contains source/maps ($($tsLeak.Name)). Aborting." }
    # Spot-check: a known file must carry obfuscation hallmarks.
    # NOTE: with renameGlobals:false the exported function NAME (parseLicenseKey)
    # is intentionally preserved so module.exports keeps working - that is NOT a
    # failure. What proves obfuscation is the hex identifier pattern (_0x....) and
    # the absence of the original readable doc-comment + literal logic.
    $probe = Join-Path $STAGE_DIR "dist\utils\licenseManager.js"
    if (Test-Path $probe) {
        $body = Get-Content $probe -Raw
        if ($body -notmatch '_0x[0-9a-fA-F]') { Fail "licenseManager.js shows no obfuscation hallmark. Aborting." }
        if ($body -match 'Key format \(v2') { Fail "licenseManager.js still contains readable source comments. Aborting." }
    }
}
Ok "Safety checks passed."

##############################################################################
# [8] VERSION + ZIP
##############################################################################
Step 8 "Writing VERSION + creating ZIP..."
"$version" | Out-File -FilePath (Join-Path $STAGE_DIR "VERSION") -Encoding ASCII

New-Item -ItemType Directory -Path $RELEASES_DIR -Force | Out-Null
# Build to a TEMP name and rename to the final name ONLY after it's complete +
# verified. This guarantees the final-named zip never exists in a half-written
# state - so anyone copying it always gets a complete file (no partial/corrupt
# extractions like the missing dist/data/seed.js seen on a mid-rebuild copy).
$ZIP_TMP = "$ZIP_PATH.building"
if (Test-Path $ZIP_TMP)  { Remove-Item $ZIP_TMP  -Force }
if (Test-Path $ZIP_PATH) { Warn "Will replace existing $ZIP_NAME on completion." }

# Build the ZIP manually so every entry uses FORWARD-SLASH separators.
# .NET Framework's CreateFromDirectory writes backslashes on Windows, which break
# extraction in 7-Zip and Linux 'unzip'. We normalize each entry name to '/'.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$fs  = [System.IO.File]::Open($ZIP_TMP, [System.IO.FileMode]::Create)
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
$count = 0
# Push into the stage dir so Resolve-Path -Relative yields clean ".\a\b" entries.
# (Avoids 8.3-shortname vs long-name length mismatches that produced leading '/'.)
Push-Location $STAGE_DIR
try {
    $files = Get-ChildItem -Recurse -File -Force
    foreach ($f in $files) {
        # Canonical relative path -> forward slashes -> strip ONLY the leading "./"
        # (NOT TrimStart('.') - that would eat the dot of dotfiles like .env.example
        #  and .playwright-browsers, breaking the bundled browser path.)
        $rel = (Resolve-Path -LiteralPath $f.FullName -Relative)
        $rel = ($rel -replace '\\','/') -replace '^\./',''
        # \\?\ long-path prefix avoids MAX_PATH failures inside deep node_modules
        $srcPath = "\\?\" + $f.FullName
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip, $srcPath, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        $count++
    }
    Info "Added $count files to archive."
} finally {
    Pop-Location
    $zip.Dispose()
    $fs.Dispose()
}

$sizeMB = [math]::Round((Get-Item $ZIP_TMP).Length / 1MB, 1)
Ok "ZIP written ($sizeMB MB, forward-slash entries) - verifying before finalizing..."

# -- Post-zip assertions: catch missing files / naming regressions before shipping
$verifyZip = [System.IO.Compression.ZipFile]::OpenRead($ZIP_TMP)
try {
    $names = $verifyZip.Entries | ForEach-Object { $_.FullName }
    $badSep  = ($names | Where-Object { $_ -match '\\' -or $_.StartsWith('/') }).Count
    if ($badSep -gt 0) { Fail "ZIP has $badSep entries with backslash or leading slash (extraction-unsafe)." }
    if ($names -notcontains "dist/ui/server.js") { Fail "ZIP missing dist/ui/server.js." }
    if ($names -notcontains "dist/data/seed.js") { Fail "ZIP missing dist/data/seed.js (server requires it at startup)." }
    if ($names -notcontains ".env.example")      { Fail "ZIP missing .env.example (dotfile got mangled?)." }
    if ($names -notcontains "recorder-extension/manifest.json") { Fail "ZIP missing recorder-extension (Chrome recorder)." }
    if (-not ($names -like "node_modules/express/*")) { Fail "ZIP missing bundled node_modules." }
    if (-not $Slim) {
        # Runtime assets that the compiled server serves/reads (the gap that broke dev)
        if ($names -notcontains "dist/ui/public/index.html") { Fail "ZIP missing dist/ui/public/index.html (static assets not bundled)." }
        if ($names -notcontains "dist/ui/public/login.html") { Fail "ZIP missing dist/ui/public/login.html." }
        if ($names -notcontains "src/data/keywords.json")    { Fail "ZIP missing src/data/keywords.json (cwd-relative keyword reads would fail)." }
    }
    if (-not $NoBrowsers -and -not $Slim) {
        if (-not ($names | Where-Object { $_ -like ".playwright-browsers/chromium-*" })) {
            Fail "ZIP missing .playwright-browsers (dotfile mangled or not bundled)."
        }
    }
    Ok "ZIP post-build assertions passed (separators + key files + dotfiles intact)."
} finally { $verifyZip.Dispose() }

# Atomic finalize: only now does the complete, verified zip take the final name.
if (Test-Path $ZIP_PATH) { Remove-Item $ZIP_PATH -Force }
Move-Item $ZIP_TMP $ZIP_PATH -Force
Ok "Finalized: $ZIP_NAME ($sizeMB MB)"

Remove-Item $STAGE_DIR -Recurse -Force

##############################################################################
# Summary
##############################################################################
Banner "Package Ready!"
Write-Host "  File : $ZIP_PATH"  -ForegroundColor Green
Write-Host "  Size : $sizeMB MB"  -ForegroundColor Green
Write-Host "  Mode : $MODE"        -ForegroundColor Green
Write-Host ""
Write-Host "  Customer install (ONE click, nothing to build/download):" -ForegroundColor White
Write-Host "    1. Send $ZIP_NAME to the customer" -ForegroundColor Gray
Write-Host "    2. Right-click -> Extract All  (e.g. to C:\qa-agent-platform)" -ForegroundColor Gray
Write-Host "    3. Right-click install.ps1 -> Run with PowerShell (as Administrator)" -ForegroundColor Gray
Write-Host "       or: powershell -ExecutionPolicy Bypass -File install.ps1" -ForegroundColor Yellow
Write-Host ""
if (-not $Slim) {
    Write-Host "  Hardening: dist/ is OBFUSCATED. No TypeScript source ships." -ForegroundColor Green
    Write-Host "  Note: VENDOR_SECRET is buried in obfuscated output, not removed." -ForegroundColor Yellow
    Write-Host "        For forgery-proof licensing, migrate key checksum to asymmetric (RSA) signing." -ForegroundColor Yellow
}
Write-Host ""

# robocopy returns exit code 1 on SUCCESS ("files copied"), which otherwise leaks
# into $LASTEXITCODE and makes callers/CI think packaging failed. Force clean exit.
exit 0

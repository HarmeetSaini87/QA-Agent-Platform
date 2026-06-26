##############################################################################
#  install.ps1  -  QA Agent Platform  -  One-Click Installer  (Hardened v2.0)
#  Version: 2.0  |  2026-06-22
#
#  Works on: Windows Server 2016+ AND Windows 10 / 11 (Pro, Enterprise, Home).
#
#  ONE-CLICK install - nothing is built, compiled, or downloaded on this machine
#  when using a FULL hardened package:
#    - dist/                already compiled + obfuscated  (no build step)
#    - node_modules/        already bundled                (no npm install)
#    - .playwright-browsers/ already bundled               (no browser download)
#
#  USAGE (run as Administrator):
#    Right-click this file -> "Run with PowerShell"   (auto-elevates)
#  or:
#    powershell -ExecutionPolicy Bypass -File install.ps1
#    powershell -ExecutionPolicy Bypass -File install.ps1 -Unattended
#    powershell -ExecutionPolicy Bypass -File install.ps1 -Port 8080 -EnableIIS
#
#  Steps:
#    [0]  Self-elevate + collect settings (or use defaults in -Unattended)
#    [1]  Detect Windows edition
#    [2]  Ensure Node.js (bundled > system >= 18 > winget > clear error)
#    [3]  Ensure NSSM (bundled > system > winget > direct download)
#    [4]  Place files (in-place by default; copy if a different target chosen)
#    [5]  Generate .env with secure random secrets
#    [6]  Verify bundled dist + node_modules + browsers (fallback only if missing)
#    [7]  Register Windows Service (NSSM)
#    [8]  Firewall rule (graceful on Home edition)
#    [9]  Optional hosts entry
#    [10] Optional IIS reverse proxy (-EnableIIS; degrades gracefully)
#    [11] Start + verify HTTP
#    [12] Summary
##############################################################################

param(
    [string]$InstallDir = "",
    [string]$Port       = "",
    [string]$Hostname   = "",
    [string]$OrgName    = "",
    [switch]$Unattended,
    [switch]$EnableIIS
)

# -- Self-elevate to Administrator ---------------------------------------------
if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Host "Not running as Administrator - relaunching elevated..." -ForegroundColor Yellow
    $argList = @("-NoProfile","-ExecutionPolicy","Bypass","-File","`"$PSCommandPath`"")
    if ($InstallDir) { $argList += @("-InstallDir","`"$InstallDir`"") }
    if ($Port)       { $argList += @("-Port",$Port) }
    if ($Hostname)   { $argList += @("-Hostname",$Hostname) }
    if ($OrgName)    { $argList += @("-OrgName","`"$OrgName`"") }
    if ($Unattended) { $argList += "-Unattended" }
    if ($EnableIIS)  { $argList += "-EnableIIS" }
    Start-Process PowerShell -ArgumentList $argList -Verb RunAs
    exit
}

# NOTE: deliberately NOT "Stop". On Windows PowerShell 5.1, a native command
# writing to stderr (nssm "Can't open service!", winget progress, etc.) becomes a
# TERMINATING error under -EAP Stop EVEN when redirected (2>&1 or 2>$null), halting
# the installer mid-run. We use "Continue" and gate every critical step explicitly
# (Test-Path / $LASTEXITCODE / Get-Service + Fail()).
$ErrorActionPreference = "Continue"
$ProgressPreference    = "SilentlyContinue"

# -- Output helpers ------------------------------------------------------------
function Info  { param($m) Write-Host "  $m" -ForegroundColor Cyan }
function Ok    { param($m) Write-Host "  [OK]  $m" -ForegroundColor Green }
function Warn  { param($m) Write-Host "  [!]   $m" -ForegroundColor Yellow }
function Fail  { param($m) Write-Host "  [ERR] $m" -ForegroundColor Red; if ($LOG_FILE) { Log "FATAL: $m" }; exit 1 }
function Step  { param($n,$m) Write-Host "`n[$n] $m" -ForegroundColor White }
function Banner {
    param($m)
    $line = "=" * 62
    Write-Host "`n$line" -ForegroundColor Cyan
    Write-Host "  $m" -ForegroundColor Cyan
    Write-Host "$line`n" -ForegroundColor Cyan
}
$LOG_FILE = $null
function Log { param($m) if ($LOG_FILE) { $ts = Get-Date -f "yyyy-MM-dd HH:mm:ss"; "$ts  $m" | Add-Content $LOG_FILE -Encoding UTF8 } }

Banner "QA Agent Platform - One-Click Installer v2.0"

# -- Paths: the package lives one level up from this script --------------------
$SCRIPT_DIR = Split-Path -Parent $MyInvocation.MyCommand.Path
$SOURCE_DIR = Split-Path -Parent $SCRIPT_DIR

##############################################################################
# [0] Settings
##############################################################################
Step 0 "Configuration"

function Read-WithDefault {
    param($prompt, $default)
    if ($Unattended) { return $default }
    $v = Read-Host "  $prompt [$default]"
    if ($v -and $v.Trim()) { return $v.Trim() } else { return $default }
}

# Default to IN-PLACE install (where the package was extracted) - fastest + safest.
$defaultInstall = $SOURCE_DIR
if (-not $InstallDir) { $InstallDir = Read-WithDefault "Install path" $defaultInstall }
if (-not $Port)       { $Port       = Read-WithDefault "Server port" "3000" }
if (-not $Hostname -and -not $Unattended) { $Hostname = Read-WithDefault "Friendly hostname (blank to skip)" "" }
if (-not $OrgName)    { $OrgName     = Read-WithDefault "Organisation / Customer name" "QA Platform" }

# Ask about IIS friendly-URL site (Windows). Needs a hostname.
if (-not $EnableIIS -and -not $Unattended) {
    $iisAns = Read-Host "  Set up an IIS website with a friendly URL (reverse proxy on port 80)? (y/N)"
    if ($iisAns -and $iisAns.ToUpper() -eq "Y") { $EnableIIS = $true }
}
if ($EnableIIS -and -not $Hostname) {
    if ($Unattended) {
        Warn "IIS requested but no -Hostname given in unattended mode; IIS site will be skipped."
        $EnableIIS = $false
    } else {
        $Hostname = Read-WithDefault "IIS friendly hostname (required for IIS site)" "qa-platform.local"
    }
}

Write-Host ""
Info "Install path : $InstallDir"
Info "Port         : $Port"
Info "Hostname     : $(if ($Hostname) { $Hostname } else { '(none - use IP:port)' })"
Info "Org name     : $OrgName"
Info "IIS proxy    : $(if ($EnableIIS) { 'yes (optional)' } else { 'no' })"
Write-Host ""
if (-not $Unattended) {
    $confirm = Read-Host "  Proceed? (Y/n)"
    if ($confirm -and $confirm.ToUpper() -ne "Y") { Write-Host "Cancelled."; exit 0 }
}

# Logging
$LOG_DIR  = Join-Path $InstallDir "logs"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
New-Item -ItemType Directory -Path $LOG_DIR     -Force | Out-Null
$LOG_FILE = Join-Path $LOG_DIR "install.log"
Log "Install started. Path=$InstallDir Port=$Port Hostname=$Hostname Unattended=$Unattended IIS=$EnableIIS"

##############################################################################
# [1] Windows edition
##############################################################################
Step 1 "Detecting Windows edition..."
try {
    $os = Get-CimInstance Win32_OperatingSystem
    $caption = $os.Caption
    $isServer = $caption -match "Server"
    $isHome   = $caption -match "Home"
    Ok "$caption"
    Log "OS: $caption"
    if ($isHome) { Warn "Home edition detected - firewall rule + IIS may be limited (handled gracefully)." }
} catch {
    Warn "Could not determine Windows edition (continuing)."
}

##############################################################################
# [2] Node.js  (bundled > system >= 18 > winget)
##############################################################################
Step 2 "Ensuring Node.js runtime..."

$bundledNode = Join-Path $SOURCE_DIR "node-runtime\node.exe"
$nodeOk = $false

if (Test-Path $bundledNode) {
    # Air-gapped friendly: vendor dropped a portable Node into the package.
    $nodeDir = Split-Path -Parent $bundledNode
    $env:PATH = "$nodeDir;$env:PATH"
    $v = & $bundledNode --version 2>&1
    Ok "Using bundled Node.js $v (portable, no install needed)."
    Log "Bundled node: $v"
    $nodeOk = $true
} else {
    try {
        $v = node --version 2>&1
        if ($v -match "v(\d+)") {
            if ([int]$Matches[1] -ge 18) { Ok "System Node.js $v (>= 18)."; $nodeOk = $true }
            else { Warn "System Node.js $v too old (need >= 18)." }
        }
    } catch { Warn "Node.js not found on system." }

    if (-not $nodeOk) {
        Info "Installing Node.js 20 LTS via winget..."
        try {
            winget install OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements 2>&1 | Tee-Object -FilePath $LOG_FILE -Append
            $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
            $v = node --version 2>&1
            if ($v -match "v\d+") { Ok "Node.js $v installed."; $nodeOk = $true }
        } catch { }
    }
}
if (-not $nodeOk) {
    Fail "Node.js 18+ is required and could not be installed automatically. Install LTS from https://nodejs.org then re-run this installer. (Tip: ask the vendor for a package with bundled node-runtime\ for offline installs.)"
}

##############################################################################
# [3] NSSM  (bundled > system > winget > direct download)
##############################################################################
Step 3 "Ensuring NSSM (Windows Service manager)..."
$nssmPath = $null

$bundledNssm = Join-Path $SOURCE_DIR "tools\nssm\nssm.exe"
if (Test-Path $bundledNssm) {
    $nssmPath = $bundledNssm
    Ok "Using bundled NSSM."
} else {
    foreach ($p in @("nssm","C:\Tools\nssm\win64\nssm.exe","C:\nssm\win64\nssm.exe")) {
        try { $out = & $p version 2>&1; if ($out -match "NSSM") { $nssmPath = $p; break } } catch {}
    }
    if (-not $nssmPath) {
        Info "Installing NSSM via winget..."
        try {
            winget install NSSM.NSSM --silent --accept-source-agreements --accept-package-agreements 2>&1 | Tee-Object -FilePath $LOG_FILE -Append
            $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
            $nssmPath = "nssm"
            & $nssmPath version 2>&1 | Out-Null
            Ok "NSSM installed."
        } catch {
            Warn "winget failed - downloading NSSM directly..."
            try {
                $nssmZip = "$env:TEMP\nssm.zip"
                Invoke-WebRequest "https://nssm.cc/release/nssm-2.24.zip" -OutFile $nssmZip
                Expand-Archive $nssmZip "$env:TEMP\nssm-extract" -Force
                $exe = Get-ChildItem "$env:TEMP\nssm-extract" -Recurse -Filter "nssm.exe" | Where-Object { $_.DirectoryName -like "*win64*" } | Select-Object -First 1
                $dest = "C:\Tools\nssm\win64"; New-Item -ItemType Directory -Path $dest -Force | Out-Null
                Copy-Item $exe.FullName "$dest\nssm.exe" -Force
                $nssmPath = "$dest\nssm.exe"
                Ok "NSSM installed at $dest"
            } catch { Fail "Could not obtain NSSM. Download from https://nssm.cc, place nssm.exe in tools\nssm\, and re-run." }
        }
    } else { Ok "NSSM found at $nssmPath" }
}

##############################################################################
# [4] Place files (in-place by default)
##############################################################################
Step 4 "Placing platform files..."
$srcResolved = (Resolve-Path $SOURCE_DIR).Path
$dstResolved = (Resolve-Path $InstallDir -ErrorAction SilentlyContinue).Path

if ($dstResolved -and ($srcResolved -eq $dstResolved)) {
    Ok "In-place install - no copy needed."
    Log "In-place (source == install)."
} else {
    Info "Copying package to $InstallDir via robocopy (includes node_modules + browsers)..."
    # Exclude runtime-generated dirs only. NOTE: /XD with BARE names excludes dirs at
    # ANY depth - that wrongly dropped dist/data (compiled seed.js the server requires)
    # and src/data (keywords.json), causing MODULE_NOT_FOUND '../data/seed' on boot.
    # Anchor each exclusion to the SOURCE ROOT so only the top-level runtime dirs skip.
    $rc = robocopy $srcResolved $InstallDir /E /NFL /NDL /NJH /NJS /NP /MT:16 `
        /XD (Join-Path $srcResolved "data") `
            (Join-Path $srcResolved "results") `
            (Join-Path $srcResolved "test-results") `
            (Join-Path $srcResolved "logs") `
            (Join-Path $srcResolved ".git")
    if ($LASTEXITCODE -ge 8) { Fail "robocopy failed (code $LASTEXITCODE). Check disk space / permissions." }
    Ok "Files copied."
    Log "Copied $srcResolved -> $InstallDir"
}

# Ensure runtime directories exist (server seeds clean data on first boot)
foreach ($d in @("data","results","test-results","logs","tests\codegen","test-plans","reports")) {
    New-Item -ItemType Directory -Path (Join-Path $InstallDir $d) -Force | Out-Null
}
Ok "Runtime directories ready."

##############################################################################
# [5] .env
##############################################################################
Step 5 "Creating .env configuration..."
$envFile = Join-Path $InstallDir ".env"
if (Test-Path $envFile) {
    Warn ".env exists - preserving existing secrets."
} else {
    # Generate two 32-byte secrets. Use the INSTANCE method GetBytes([byte[]]),
    # which exists on BOTH Windows PowerShell 5.1 (.NET Framework) and PS 7+ (.NET).
    # NOTE: the static RandomNumberGenerator::GetBytes(int) is .NET 6+ ONLY and
    # throws "does not contain a method named 'GetBytes'" on PS 5.1.
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $b1 = New-Object 'System.Byte[]' 32; $rng.GetBytes($b1); $secret1 = [System.Convert]::ToBase64String($b1)
    $b2 = New-Object 'System.Byte[]' 32; $rng.GetBytes($b2); $secret2 = [System.Convert]::ToBase64String($b2)
    $rng.Dispose()
    $envContent = @"
# QA Agent Platform - Environment Configuration
# Generated by installer on $(Get-Date -f "yyyy-MM-dd HH:mm:ss")
# -------------------------------------------------------
UI_PORT=$Port
APP_ENV=production
APP_ENV_LABEL=$OrgName

# Security - DO NOT share these values
SESSION_SECRET=$secret1
QA_SECRET_KEY=$secret2

# Data paths
DATA_DIR=./data
TEST_RESULTS_DIR=./test-results
RESULTS_DIR=./results
REPORTS_DIR=./reports
TEST_PLANS_DIR=./test-plans

# Test execution
HEADLESS=true
# Per-test timeout (ms). On-prem apps under test are often slower than dev, and a
# test must finish ALL its steps within this budget. 60s gives slow pages headroom;
# raise further (e.g. 90000/120000) for very slow apps. (Was 30000 — too tight on-prem.)
DEFAULT_TIMEOUT=60000
SCREENSHOT_MODE=only-on-failure

# Self-contained Playwright browsers (bundled in package)
PLAYWRIGHT_BROWSERS_PATH=./.playwright-browsers

# Application under test (set to the customer's app URL)
APP_BASE_URL=https://your-application-url.com

SESSION_COOKIE_NAME=qa-platform.sid
LOG_LEVEL=info
"@
    $envContent | Out-File -FilePath $envFile -Encoding UTF8
    Ok ".env created with secure random secrets."
}

##############################################################################
# [6] Verify bundled artifacts (fallback only if missing)
##############################################################################
Step 6 "Verifying bundled runtime..."

# dist (compiled + obfuscated) - required, no build on this machine
$distServer = Join-Path $InstallDir "dist\ui\server.js"
if (-not (Test-Path $distServer)) {
    Fail "dist\ui\server.js missing - package is incomplete. Re-extract the FULL package and retry."
}
Ok "Compiled server present (dist/ui/server.js)."

# node_modules - required, no npm install on this machine
$nm = Join-Path $InstallDir "node_modules"
if (-not (Test-Path (Join-Path $nm "express"))) {
    Warn "node_modules incomplete - attempting npm install as fallback (needs internet)..."
    Set-Location $InstallDir
    npm install --omit=dev 2>&1 | Add-Content $LOG_FILE -Encoding UTF8
    if ($LASTEXITCODE -ne 0) { Fail "node_modules missing and npm install failed. Use a FULL package with bundled node_modules." }
    Ok "node_modules installed (fallback)."
} else {
    Ok "node_modules bundled and present."
}

# Browsers - required for test execution; fallback to download only if missing
$pwPath = Join-Path $InstallDir ".playwright-browsers"
$env:PLAYWRIGHT_BROWSERS_PATH = $pwPath
$haveChromium = (Test-Path $pwPath) -and (Get-ChildItem $pwPath -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue | Select-Object -First 1)
if (-not $haveChromium) {
    Warn "Bundled browsers missing - attempting download as fallback (this step has failed on locked-down machines before)..."
    Set-Location $InstallDir
    npx playwright install chromium firefox webkit 2>&1 | Add-Content $LOG_FILE -Encoding UTF8
    if ($LASTEXITCODE -ne 0) {
        Warn "Browser download failed. Ask the vendor for a package with bundled .playwright-browsers."
        Warn "Manual fix: copy the vendor's .playwright-browsers folder into $InstallDir"
    } else { Ok "Browsers downloaded (fallback)." }
} else {
    Ok "Playwright browsers bundled and present (no download needed)."
}

##############################################################################
# [7] Windows Service via NSSM
##############################################################################
Step 7 "Registering Windows Service..."
$SERVICE_NAME   = "QAAgentPlatform"
$STARTUP_SCRIPT = Join-Path $InstallDir "scripts\start-qa-platform.ps1"

# nssm prints to STDERR (e.g. "Can't open service!" when none exists yet, which is
# NORMAL). Under -EAP Stop, native stderr becomes a TERMINATING error and halts the
# script. So run this whole block with EAP=Continue and verify success via Get-Service
# (a pure-PowerShell check that never trips on native stderr).
$prevEAP = $ErrorActionPreference
$ErrorActionPreference = 'Continue'

if (Get-Service -Name $SERVICE_NAME -ErrorAction SilentlyContinue) {
    Warn "Existing service found - removing..."
    & $nssmPath stop   $SERVICE_NAME 2>$null | Out-Null
    & $nssmPath remove $SERVICE_NAME confirm 2>$null | Out-Null
    Start-Sleep 2
}

& $nssmPath install $SERVICE_NAME powershell.exe `
    "-ExecutionPolicy" "Bypass" "-NonInteractive" "-File" "`"$STARTUP_SCRIPT`"" 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME AppDirectory   $InstallDir 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME DisplayName    "QA Agent Platform" 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME Description    "QA Agent Platform - AI Test Automation ($OrgName)" 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME Start          SERVICE_AUTO_START 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME AppStdout      (Join-Path $LOG_DIR "service.log") 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME AppStderr      (Join-Path $LOG_DIR "service-error.log") 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME AppRotateFiles 1 2>$null | Out-Null
& $nssmPath set $SERVICE_NAME AppRotateBytes 10485760 2>$null | Out-Null

$ErrorActionPreference = $prevEAP
if (-not (Get-Service -Name $SERVICE_NAME -ErrorAction SilentlyContinue)) {
    Fail "Service registration failed - NSSM did not create '$SERVICE_NAME'. Ensure you ran as Administrator and NSSM is valid."
}
Ok "Service '$SERVICE_NAME' registered."
Log "NSSM service installed."

##############################################################################
# [8] Firewall rule (graceful on Home)
##############################################################################
Step 8 "Adding firewall rule for port $Port..."
try {
    $ruleName = "QA Agent Platform (port $Port)"
    $existsRule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    if ($existsRule) { Ok "Firewall rule already exists." }
    else {
        New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
        Ok "Firewall rule added."
    }
} catch {
    Warn "Could not add firewall rule automatically (common on Home edition). Add an inbound TCP allow for port $Port manually if remote access is needed."
}

##############################################################################
# [9] Hosts entry (optional)
##############################################################################
if ($Hostname) {
    Step 9 "Adding hosts entry for $Hostname..."
    try {
        $hostsFile = "$env:windir\System32\drivers\etc\hosts"
        $serverIP  = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" } | Select-Object -First 1).IPAddress
        if (Select-String -Path $hostsFile -Pattern ([regex]::Escape($Hostname)) -Quiet) {
            Ok "Hosts entry already exists."
        } else {
            Add-Content -Path $hostsFile -Value "`n$serverIP`t$Hostname" -Encoding ASCII
            Ok "Hosts entry added: $serverIP $Hostname"
        }
    } catch { Warn "Could not modify hosts file: $_" }
}

##############################################################################
# [10] Optional IIS reverse-proxy site (friendly URL on port 80)
##############################################################################
if ($EnableIIS) {
    Step 10 "Configuring IIS reverse-proxy website..."
    if (-not $Hostname) {
        Warn "IIS site requested but no hostname provided - skipping. Re-run with -Hostname <name>."
    } else {
        # Delegate to the dedicated, self-installing IIS script. It installs IIS
        # features + URL Rewrite + ARR FIRST if missing, then creates the site,
        # binds the hostname, proxies to localhost:$Port, and adds the hosts entry.
        $iisScript = Join-Path $InstallDir "scripts\setup-iis.ps1"
        if (-not (Test-Path $iisScript)) {
            Warn "scripts\setup-iis.ps1 not found in package - skipping IIS setup."
        } else {
            try {
                & $iisScript -HostName $Hostname -Port $Port -AddHostsEntry
                Ok "IIS reverse-proxy site configured (http://$Hostname -> localhost:$Port)."
            } catch {
                Warn "IIS setup did not complete: $_"
                Warn "Not a problem - the platform still runs on http://<host>:$Port via the Windows Service."
            }
        }
    }
}

##############################################################################
# [11] Start + verify
##############################################################################
Step 11 "Starting the service..."
$prevEAP = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
& $nssmPath start $SERVICE_NAME 2>$null | Out-Null
$ErrorActionPreference = $prevEAP
Start-Sleep 7

$url = "http://localhost:$Port"
try {
    $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 20
    if ($r.StatusCode -eq 200 -or $r.StatusCode -eq 302) { Ok "Server is UP - HTTP $($r.StatusCode)" }
    else { Warn "Server responded HTTP $($r.StatusCode) - check $LOG_DIR\service-error.log" }
} catch {
    # 302 redirect to /login throws in some PS versions - treat reachable as up
    if ($_.Exception.Response.StatusCode.value__ -in 200,302) { Ok "Server is UP (redirect to login)." }
    else {
        Warn "Server did not respond yet. Give it a few seconds, then open $url."
        Warn "If it stays down, check $LOG_DIR\service-error.log"
    }
}

##############################################################################
# [12] Summary
##############################################################################
Banner "Installation Complete!"
$accessUrl = if ($Hostname) { "http://$Hostname" } else { "http://<server-ip>:$Port" }
Write-Host "  Platform URL  :  $accessUrl"            -ForegroundColor Green
Write-Host "  Local URL     :  http://localhost:$Port" -ForegroundColor Green
Write-Host ""
Write-Host "  Default login :"                          -ForegroundColor White
Write-Host "    Username : admin"                        -ForegroundColor Yellow
Write-Host "    Password : Admin@123  (forced change on first login)" -ForegroundColor Yellow
Write-Host ""
Write-Host "  Service name  : $SERVICE_NAME"             -ForegroundColor White
Write-Host "  Install dir   : $InstallDir"               -ForegroundColor White
Write-Host "  Logs          : $LOG_DIR"                  -ForegroundColor White
Write-Host ""
Write-Host "  Service commands:"                         -ForegroundColor White
Write-Host "    Start   :  nssm start   $SERVICE_NAME"   -ForegroundColor Gray
Write-Host "    Stop    :  nssm stop    $SERVICE_NAME"   -ForegroundColor Gray
Write-Host "    Restart :  nssm restart $SERVICE_NAME"   -ForegroundColor Gray
Write-Host ""
Log "Installation complete. URL=$accessUrl"

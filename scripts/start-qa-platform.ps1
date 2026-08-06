##############################################################################
#  start-qa-platform.ps1
#  Startup script for QA Agent Platform (Windows)
#
#  Usage:
#    Run manually:    powershell -ExecutionPolicy Bypass -File "C:\qa-agent-platform\scripts\start-qa-platform.ps1"
#    As a service:    Installed via NSSM - see docs\INSTALLATION_GUIDE.md Section 8
#
#  What this script does:
#    1. Verifies Node.js is installed
#    2. Verifies node_modules exist (reminds to run npm install if not)
#    3. Verifies the TypeScript build exists (rebuilds if needed)
#    4. Loads environment from .env in the install directory
#    5. Starts the QA Agent Platform server
#    6. Restarts automatically if the server crashes (up to 5 times)
##############################################################################

$ErrorActionPreference = "Stop"

# ── Configuration ─────────────────────────────────────────────────────────────

# Set this to the folder where qa-agent-platform is installed
$INSTALL_DIR = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

$LOG_DIR      = Join-Path $INSTALL_DIR "logs"
$LOG_FILE     = Join-Path $LOG_DIR "server.log"
$MAX_RESTARTS = 5
$RESTART_WAIT = 5   # seconds between restart attempts
# Uptime beyond which an exit is treated as operational (deliberate restart, kill, reboot)
# rather than a startup crash. Below this, five in a row is a genuine crash loop and the
# monitor gives up; at or above it, the restart budget resets. See the reset block below.
$HEALTHY_UPTIME_SEC = 60

# ── Helpers ───────────────────────────────────────────────────────────────────

function Write-Log {
    param([string]$Message, [string]$Level = "INFO")
    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line      = "[$timestamp] [$Level] $Message"
    Write-Host $line
    if (!(Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
    Add-Content -Path $LOG_FILE -Value $line -Encoding UTF8
}

function Exit-WithError {
    param([string]$Message)
    Write-Log $Message "ERROR"
    exit 1
}

# ── Banner ────────────────────────────────────────────────────────────────────

Write-Log "============================================================"
Write-Log " QA Agent Platform - Startup Script"
Write-Log " Install directory : $INSTALL_DIR"
Write-Log "============================================================"

# ── Step 1: Verify Node.js ────────────────────────────────────────────────────

Write-Log "Checking Node.js..."
try {
    $nodeVersion = node --version 2>&1
    Write-Log "Node.js found: $nodeVersion"
} catch {
    Exit-WithError "Node.js is not installed or not in PATH. Install from https://nodejs.org LTS version."
}

# ── Step 2: Verify install directory ─────────────────────────────────────────

if (!(Test-Path $INSTALL_DIR)) {
    Exit-WithError "Install directory not found: $INSTALL_DIR"
}

Set-Location $INSTALL_DIR
Write-Log "Working directory: $INSTALL_DIR"

# -- Step 3: Verify node_modules -----------------------------------------------

$nodeModules = Join-Path $INSTALL_DIR "node_modules"
if (!(Test-Path $nodeModules)) {
    Write-Log "node_modules not found - running npm install..." "WARN"
    try {
        npm install 2>&1 | Tee-Object -FilePath $LOG_FILE -Append
        Write-Log "npm install completed."
    } catch {
        Exit-WithError "npm install failed. Check your internet connection and try again."
    }
}

# -- Step 4: Determine run mode (dev source vs compiled dist) ------------------
# IMPORTANT: PREFER src/ (tsx) when source is present. The dev/prod boxes have
# src/ and run via tsx, which serves static assets from src/ui/public. The
# compiled dist/ from `tsc` does NOT contain static assets (index.html, css,
# frontend js, *.json) - running it directly breaks page serving (ENOENT).
# Only hardened CUSTOMER packages (which ship NO src/ and a fully-assembled
# dist/ that already includes the static assets) fall through to dist mode.

$distServer = Join-Path $INSTALL_DIR "dist\ui\server.js"
$srcServer  = Join-Path $INSTALL_DIR "src\ui\server.ts"

if (Test-Path $srcServer) {
    $RUN_MODE = "src"
    Write-Log "Run mode: source (tsx src\ui\server.ts)"
} elseif (Test-Path $distServer) {
    $RUN_MODE = "dist"
    Write-Log "Run mode: compiled (node dist\ui\server.js)"
} else {
    Exit-WithError "Neither src\ui\server.ts nor dist\ui\server.js found. Package is incomplete."
}

# -- Step 5: Verify .env -------------------------------------------------------

$envFile = Join-Path $INSTALL_DIR ".env"
if (!(Test-Path $envFile)) {
    Write-Log ".env file not found - server will use built-in defaults." "WARN"
} else {
    Write-Log ".env found."
}

# -- Step 6: Verify Playwright browsers ---------------------------------------

Write-Log "Checking Playwright browsers..."

# Always use the project-local browser cache so any service account can find them
$PW_BROWSERS_PATH = Join-Path $INSTALL_DIR ".playwright-browsers"
$env:PLAYWRIGHT_BROWSERS_PATH = $PW_BROWSERS_PATH

if (!(Test-Path $PW_BROWSERS_PATH)) {
    Write-Log "Playwright browsers not found at $PW_BROWSERS_PATH - running install..." "WARN"
    try {
        npx playwright install chromium firefox webkit 2>&1 | Tee-Object -FilePath $LOG_FILE -Append
        Write-Log "Playwright browsers (chromium, firefox, webkit) installed."
    } catch {
        Write-Log "Playwright browser install failed. Suite runs may fail." "WARN"
    }
} else {
    Write-Log "Playwright browsers found at $PW_BROWSERS_PATH"
}

# -- Step 7: Start server with auto-restart ------------------------------------

$restartCount = 0

while ($restartCount -le $MAX_RESTARTS) {

    if ($restartCount -gt 0) {
        Write-Log "Restart attempt $restartCount of $MAX_RESTARTS in $RESTART_WAIT seconds..." "WARN"
        Start-Sleep -Seconds $RESTART_WAIT
    }

    Write-Log "Starting QA Agent Platform server..."
    # OLD: Write-Log "Access at: http://localhost:$( if ($env:UI_PORT) { $env:UI_PORT } else { '3000' } )"
    # UI_PORT lives in .env, which dotenv reads INSIDE Node - it is never exported into this
    # PowerShell process, so $env:UI_PORT was always empty here and the banner always printed
    # the 3000 fallback. This instance has only ever bound 3003. The wrong number in the log
    # was read as "dev is fighting prod for port 3000", which cost a real debugging cycle.
    # Read the port from .env so the banner states what actually happens.
    $announcePort = if ($env:UI_PORT) { $env:UI_PORT } else {
        $envFile = Join-Path $INSTALL_DIR ".env"
        $fromEnv = if (Test-Path $envFile) {
            (Select-String -Path $envFile -Pattern '^\s*UI_PORT\s*=\s*(\d+)' |
                Select-Object -First 1).Matches.Groups[1].Value
        } else { $null }
        if ($fromEnv) { $fromEnv } else { '3000' }
    }
    Write-Log "Access at: http://localhost:$announcePort"
    Write-Log "------------------------------------------------------------"

    $startedAt = Get-Date
    try {
        if ($RUN_MODE -eq "dist") {
            # Hardened/customer mode: run pre-built compiled output. No source on disk.
            $process = Start-Process -FilePath "node" `
                -ArgumentList "dist\ui\server.js" `
                -WorkingDirectory $INSTALL_DIR `
                -NoNewWindow `
                -PassThru `
                -Wait
        } else {
            # Dev mode: run TypeScript directly via tsx (no build step needed).
            $process = Start-Process -FilePath "node" `
                -ArgumentList "node_modules\tsx\dist\cli.mjs", "src\ui\server.ts" `
                -WorkingDirectory $INSTALL_DIR `
                -NoNewWindow `
                -PassThru `
                -Wait
        }

        $exitCode = $process.ExitCode
        Write-Log "Server exited with code: $exitCode" "WARN"

        # Exit code 0 = clean shutdown (e.g. NSSM stop command) - do not restart
        if ($exitCode -eq 0) {
            Write-Log "Clean shutdown detected. Not restarting."
            break
        }

    } catch {
        Write-Log "Server process error: $_" "ERROR"
    }

    # OLD: $restartCount++   (cumulative for the life of the monitor, never reset)
    # The counter treated five restarts spread over a WEEK the same as five failures in a
    # minute. Every intentional restart -- Admin > Settings > Reset Server, or force-killing
    # the PID -- exits non-zero, so each one incremented the crash budget. After five the
    # monitor printed "crashed N times, manual intervention required" and STOPPED
    # auto-restarting, leaving no recovery for a genuine crash later. Evidence: a run that
    # stayed up 20 hours (2026-08-05 05:45 -> 2026-08-06 02:12) was still counted as a crash.
    #
    # A crash loop is failures in quick succession. If the server stayed up longer than
    # $HEALTHY_UPTIME_SEC it started fine and whatever ended it was operational, not a
    # startup fault - so reset the budget.
    $uptimeSec = [int]((Get-Date) - $startedAt).TotalSeconds
    if ($uptimeSec -ge $HEALTHY_UPTIME_SEC) {
        if ($restartCount -gt 0) {
            Write-Log "Server had been up ${uptimeSec}s before exiting - not a crash loop. Restart budget reset."
        }
        $restartCount = 0
    } else {
        $restartCount++
    }

    if ($restartCount -gt $MAX_RESTARTS) {
        Exit-WithError "Server failed $MAX_RESTARTS times within ${HEALTHY_UPTIME_SEC}s each. Manual intervention required. Check logs at: $LOG_FILE"
    }
}

Write-Log "QA Agent Platform stopped."

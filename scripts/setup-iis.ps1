##############################################################################
#  setup-iis.ps1  -  QA Agent Platform  -  IIS Reverse-Proxy Site Setup
#  Version: 2.0  |  2026-06-22
#
#  Creates a friendly-URL IIS website that reverse-proxies to the local
#  Node.js service (http://localhost:<port>). Self-sufficient and idempotent:
#  if IIS / URL Rewrite / ARR are not installed, it INSTALLS THEM FIRST.
#
#  Works on: Windows Server 2016+ and Windows 10 / 11 (Pro, Enterprise).
#  (Home edition has limited IIS — basic features work; ARR may be unavailable.)
#
#  USAGE (run as Administrator):
#    powershell -ExecutionPolicy Bypass -File setup-iis.ps1 `
#        -HostName qa-platform.local -Port 3000
#
#  Parameters:
#    -HostName   Friendly host header for the site (e.g. qa-platform.local)
#    -Port       Local Node.js port to proxy to (default 3000)
#    -SiteName   IIS site name (default: qa-agent-platform)
#    -SiteRoot   Physical path for the site (default: C:\inetpub\<SiteName>)
#    -AddHostsEntry  Add 127.0.0.1 <HostName> to the local hosts file
#    -SkipModuleInstall  Do not attempt to install URL Rewrite / ARR
#
#  Offline support: drop rewrite_amd64_en-US.msi and requestRouter_amd64.msi
#  into  <package>\tools\iis\  and this script installs from there (no internet).
##############################################################################

param(
    [Parameter(Mandatory=$true)][string]$HostName,
    [string]$Port = "3000",
    [string]$SiteName = "qa-agent-platform",
    [string]$SiteRoot = "",
    [switch]$AddHostsEntry,
    [switch]$SkipModuleInstall
)

# -- Self-elevate --------------------------------------------------------------
if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Warning "Not running as Administrator - relaunching elevated..."
    $a = @("-NoProfile","-ExecutionPolicy","Bypass","-File","`"$PSCommandPath`"",
           "-HostName",$HostName,"-Port",$Port,"-SiteName",$SiteName)
    if ($SiteRoot)           { $a += @("-SiteRoot","`"$SiteRoot`"") }
    if ($AddHostsEntry)      { $a += "-AddHostsEntry" }
    if ($SkipModuleInstall)  { $a += "-SkipModuleInstall" }
    Start-Process PowerShell -ArgumentList $a -Verb RunAs
    exit
}

$ErrorActionPreference = "Stop"
$ProgressPreference    = "SilentlyContinue"

function Info { param($m) Write-Host "  $m" -ForegroundColor Cyan }
function Ok   { param($m) Write-Host "  [OK]  $m" -ForegroundColor Green }
function Warn { param($m) Write-Host "  [!]   $m" -ForegroundColor Yellow }
function Fail { param($m) Write-Host "  [ERR] $m" -ForegroundColor Red; exit 1 }
function Step { param($n,$m) Write-Host "`n[$n] $m" -ForegroundColor White }

if (-not $SiteRoot) { $SiteRoot = "C:\inetpub\$SiteName" }
$SCRIPT_DIR = Split-Path -Parent $MyInvocation.MyCommand.Path
$PKG_ROOT   = Split-Path -Parent $SCRIPT_DIR
$IIS_TOOLS  = Join-Path $PKG_ROOT "tools\iis"
$appcmd     = "$env:windir\system32\inetsrv\appcmd.exe"

Write-Host "`n==============================================================" -ForegroundColor Cyan
Write-Host "  QA Agent Platform - IIS Reverse Proxy Setup v2.0" -ForegroundColor Cyan
Write-Host "==============================================================`n" -ForegroundColor Cyan
Info "Host    : $HostName"
Info "Proxy to: http://localhost:$Port"
Info "Site    : $SiteName  ($SiteRoot)"

##############################################################################
# [1] Ensure IIS features are installed FIRST
##############################################################################
Step 1 "Ensuring IIS features are installed..."

# Feature set needed for an ARR reverse-proxy site
$features = @(
    "IIS-WebServerRole", "IIS-WebServer", "IIS-CommonHttpFeatures",
    "IIS-HttpErrors", "IIS-HttpRedirect", "IIS-StaticContent",
    "IIS-RequestFiltering", "IIS-Performance", "IIS-HttpCompressionStatic",
    "IIS-WebServerManagementTools", "IIS-ManagementConsole",
    "IIS-ApplicationInit"
)
$needReboot = $false
$isClient = (Get-CimInstance Win32_OperatingSystem).Caption -notmatch "Server"

try {
    foreach ($f in $features) {
        $state = Get-WindowsOptionalFeature -Online -FeatureName $f -ErrorAction SilentlyContinue
        if ($state -and $state.State -ne "Enabled") {
            Info "Enabling $f ..."
            $res = Enable-WindowsOptionalFeature -Online -FeatureName $f -All -NoRestart -ErrorAction Stop
            if ($res.RestartNeeded) { $needReboot = $true }
        }
    }
    Ok "IIS features present."
} catch {
    # Servers use the ServerManager / Install-WindowsFeature path
    Warn "DISM feature path failed ($_). Trying Install-WindowsFeature (Server)..."
    try {
        Import-Module ServerManager -ErrorAction Stop
        Install-WindowsFeature -Name Web-Server, Web-Http-Redirect, Web-Mgmt-Console, Web-AppInit -IncludeManagementTools -ErrorAction Stop | Out-Null
        Ok "IIS features installed via Install-WindowsFeature."
    } catch {
        Fail "Could not install IIS features automatically: $_. Install IIS via 'Turn Windows features on or off' and re-run."
    }
}
if (-not (Test-Path $appcmd)) { Fail "appcmd.exe still not found - IIS not available on this Windows edition." }

##############################################################################
# [2] Ensure URL Rewrite + ARR modules (install if missing)
##############################################################################
Step 2 "Ensuring URL Rewrite + ARR modules..."

function Test-Module([string]$section) {
    $out = & $appcmd list config -section:$section 2>&1
    return ($LASTEXITCODE -eq 0 -and $out -notmatch "Unknown config section")
}
function Install-Msi([string]$name, [string]$url) {
    $bundled = Join-Path $IIS_TOOLS $name
    $msi = $null
    if (Test-Path $bundled) { $msi = $bundled; Info "Using bundled $name" }
    elseif (-not $SkipModuleInstall) {
        $msi = Join-Path $env:TEMP $name
        Info "Downloading $name ..."
        try { Invoke-WebRequest $url -OutFile $msi -UseBasicParsing }
        catch { Warn "Download failed for $name : $_"; return $false }
    } else { return $false }
    Info "Installing $name (silent)..."
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
    return ($p.ExitCode -eq 0 -or $p.ExitCode -eq 3010)
}

$rewriteOk = Test-Module "system.webServer/rewrite"
if (-not $rewriteOk) {
    $rewriteOk = Install-Msi "rewrite_amd64_en-US.msi" "https://download.microsoft.com/download/1/2/8/128E2E22-C1B9-44A4-BE2A-5859ED1D4592/rewrite_amd64_en-US.msi"
    if ($rewriteOk) { Ok "URL Rewrite installed." }
} else { Ok "URL Rewrite already present." }

$arrOk = Test-Module "system.webServer/proxy"
if (-not $arrOk) {
    $arrOk = Install-Msi "requestRouter_amd64.msi" "https://download.microsoft.com/download/E/9/8/E9849D6A-020E-47E4-9FD0-A023E99B54EB/requestRouter_amd64.msi"
    if ($arrOk) { Ok "ARR installed." }
} else { Ok "ARR already present." }

if (-not $rewriteOk -or -not $arrOk) {
    Warn "URL Rewrite and/or ARR could not be installed automatically."
    Warn "  - Online: install from https://www.iis.net/downloads/microsoft/url-rewrite and .../application-request-routing"
    Warn "  - Offline: place rewrite_amd64_en-US.msi + requestRouter_amd64.msi in $IIS_TOOLS and re-run."
    Fail "Cannot create reverse-proxy site without these modules. (The platform still works directly on http://<ip>:$Port.)"
}

##############################################################################
# [3] Enable ARR proxy + unlock X-Forwarded-* server variables
##############################################################################
Step 3 "Enabling ARR proxy + unlocking forwarded headers..."
& $appcmd set config -section:system.webServer/proxy /enabled:True /commit:apphost 2>&1 | Out-Null
foreach ($var in @("HTTP_X_FORWARDED_FOR","HTTP_X_FORWARDED_HOST","HTTP_X_FORWARDED_PROTO")) {
    & $appcmd set config -section:system.webServer/rewrite/allowedServerVariables /+"[name='$var']" /commit:apphost 2>&1 | Out-Null
}
Ok "ARR proxy enabled; forwarded headers unlocked."

##############################################################################
# [4] Create site root + web.config (reverse proxy to chosen port)
##############################################################################
Step 4 "Creating site root + web.config..."
New-Item -ItemType Directory -Path $SiteRoot -Force | Out-Null

$webConfig = @"
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
        <rule name="QAAgentPlatform-ReverseProxy" stopProcessing="true">
          <match url="(.*)" />
          <conditions>
            <add input="{CACHE_URL}" pattern="^(https?)://" />
          </conditions>
          <action type="Rewrite" url="http://localhost:$Port/{R:1}" />
          <serverVariables>
            <set name="HTTP_X_FORWARDED_FOR"   value="{REMOTE_ADDR}" />
            <set name="HTTP_X_FORWARDED_HOST"  value="{HTTP_HOST}" />
            <set name="HTTP_X_FORWARDED_PROTO" value="{C:1}" />
          </serverVariables>
        </rule>
      </rules>
    </rewrite>
    <defaultDocument enabled="false" />
    <directoryBrowse enabled="false" />
    <httpProtocol>
      <customHeaders>
        <add name="Cache-Control" value="no-store, no-cache, must-revalidate" />
        <add name="Pragma" value="no-cache" />
      </customHeaders>
    </httpProtocol>
    <security>
      <requestFiltering>
        <requestLimits maxAllowedContentLength="104857600" />
      </requestFiltering>
    </security>
  </system.webServer>
</configuration>
"@
$webConfig | Out-File -FilePath (Join-Path $SiteRoot "web.config") -Encoding UTF8
Ok "web.config written (proxy -> http://localhost:$Port)."

##############################################################################
# [5] Create app pool + site + host binding (idempotent)
##############################################################################
Step 5 "Creating IIS app pool + site..."

# App pool (No Managed Code — IIS only proxies, no .NET runtime needed)
$poolExists = (& $appcmd list apppool /name:"$SiteName" 2>&1) -match $SiteName
if (-not $poolExists) { & $appcmd add apppool /name:"$SiteName" 2>&1 | Out-Null }
& $appcmd set apppool /apppool.name:"$SiteName" /managedRuntimeVersion:"" 2>&1 | Out-Null
& $appcmd set apppool /apppool.name:"$SiteName" /startMode:"AlwaysRunning" 2>&1 | Out-Null

# Site
$siteExists = (& $appcmd list site /name:"$SiteName" 2>&1) -match $SiteName
if (-not $siteExists) {
    & $appcmd add site /name:"$SiteName" /physicalPath:"$SiteRoot" /bindings:"http/*:80:$HostName" 2>&1 | Out-Null
    Ok "Site '$SiteName' created (binding http/*:80:$HostName)."
} else {
    # Ensure the host binding exists
    $b = & $appcmd list site /name:"$SiteName" /text:bindings 2>&1
    if ($b -notmatch [regex]::Escape(":80:$HostName")) {
        & $appcmd set site /site.name:"$SiteName" /+bindings.[protocol='http',bindingInformation='*:80:$HostName'] 2>&1 | Out-Null
    }
    & $appcmd set site /site.name:"$SiteName" /[path='/'].physicalPath:"$SiteRoot" 2>&1 | Out-Null
    Ok "Site '$SiteName' updated (binding http/*:80:$HostName)."
}
& $appcmd set site /site.name:"$SiteName" /applicationDefaults.applicationPool:"$SiteName" 2>&1 | Out-Null
& $appcmd start apppool /apppool.name:"$SiteName" 2>&1 | Out-Null
& $appcmd start site /site.name:"$SiteName" 2>&1 | Out-Null

##############################################################################
# [6] Firewall (HTTP/80) + optional hosts entry
##############################################################################
Step 6 "Firewall + hosts..."
try {
    if (-not (Get-NetFirewallRule -DisplayName "QA Agent Platform IIS (HTTP 80)" -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -DisplayName "QA Agent Platform IIS (HTTP 80)" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow | Out-Null
    }
    Ok "Firewall allows HTTP/80."
} catch { Warn "Could not add firewall rule for port 80 (add manually if needed)." }

if ($AddHostsEntry) {
    $hostsFile = "$env:windir\System32\drivers\etc\hosts"
    if (Select-String -Path $hostsFile -Pattern ([regex]::Escape($HostName)) -Quiet) {
        Ok "Hosts entry for $HostName already present."
    } else {
        Add-Content -Path $hostsFile -Value "`n127.0.0.1`t$HostName" -Encoding ASCII
        Ok "Hosts entry added: 127.0.0.1 $HostName"
    }
}

##############################################################################
# Summary
##############################################################################
Write-Host "`n==============================================================" -ForegroundColor Green
Write-Host "  IIS reverse proxy ready" -ForegroundColor Green
Write-Host "==============================================================" -ForegroundColor Green
Write-Host "  Friendly URL : http://$HostName" -ForegroundColor Green
Write-Host "  Proxies to   : http://localhost:$Port" -ForegroundColor Green
Write-Host "  Site root    : $SiteRoot" -ForegroundColor Gray
if ($needReboot) { Warn "A RESTART is recommended to finalize newly-enabled IIS features." }
Write-Host "  Remind remote users to point '$HostName' at this server (DNS or their hosts file)." -ForegroundColor Gray
Write-Host ""

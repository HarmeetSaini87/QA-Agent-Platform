# ============================================================
# QA Launchpad PROD -- IIS Reverse Proxy Setup
# Binds qa-launchpad.local -> localhost:3000
# Run ONCE as Administrator
# ============================================================

if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole] "Administrator")) {
    Write-Warning "Not running as Administrator -- relaunching with elevation..."
    Start-Process PowerShell "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Verb RunAs
    exit
}

$siteName    = "qa-launchpad-prod"
$hostName    = "qa-launchpad.local"
$serverIP    = "10.30.155.212"
$nodePort    = 3000
$siteRoot    = "C:\inetpub\qa-launchpad-prod"
$appPoolName = "qa-launchpad-prod"

Write-Host ""
Write-Host "[1/5] Enabling ARR Proxy at server level..." -ForegroundColor Cyan
& "$env:windir\system32\inetsrv\appcmd.exe" set config -section:system.webServer/proxy /enabled:True /commit:apphost
if ($LASTEXITCODE -eq 0) { Write-Host "     ARR proxy enabled." -ForegroundColor Green }
else { Write-Host "     ARR proxy may already be enabled." -ForegroundColor Yellow }

Write-Host ""
Write-Host "[2/5] Creating site folder..." -ForegroundColor Cyan
if (-not (Test-Path $siteRoot)) {
    New-Item -ItemType Directory -Path $siteRoot | Out-Null
    Write-Host "     Created: $siteRoot" -ForegroundColor Green
} else {
    Write-Host "     Folder already exists: $siteRoot" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "[3/5] Writing web.config (reverse proxy to localhost:$nodePort)..." -ForegroundColor Cyan
$webConfigContent = '<?xml version="1.0" encoding="UTF-8"?>' + "`r`n"
$webConfigContent += '<configuration>' + "`r`n"
$webConfigContent += '  <system.webServer>' + "`r`n"
$webConfigContent += '    <rewrite>' + "`r`n"
$webConfigContent += '      <rules>' + "`r`n"
$webConfigContent += '        <rule name="QALaunchpad-Prod-ReverseProxy" stopProcessing="true">' + "`r`n"
$webConfigContent += '          <match url="(.*)" />' + "`r`n"
$webConfigContent += '          <conditions>' + "`r`n"
$webConfigContent += '            <add input="{CACHE_URL}" pattern="^(https?)://" />' + "`r`n"
$webConfigContent += '          </conditions>' + "`r`n"
$webConfigContent += "          <action type=`"Rewrite`" url=`"http://localhost:$nodePort/{R:1}`" />" + "`r`n"
$webConfigContent += '          <serverVariables>' + "`r`n"
$webConfigContent += '            <set name="HTTP_X_FORWARDED_HOST" value="{HTTP_HOST}" />' + "`r`n"
$webConfigContent += '            <set name="HTTP_X_FORWARDED_PROTO" value="http" />' + "`r`n"
$webConfigContent += '          </serverVariables>' + "`r`n"
$webConfigContent += '        </rule>' + "`r`n"
$webConfigContent += '      </rules>' + "`r`n"
$webConfigContent += '    </rewrite>' + "`r`n"
$webConfigContent += '    <httpProtocol>' + "`r`n"
$webConfigContent += '      <customHeaders>' + "`r`n"
$webConfigContent += '        <add name="Cache-Control" value="no-store, no-cache, must-revalidate" />' + "`r`n"
$webConfigContent += '        <add name="Pragma" value="no-cache" />' + "`r`n"
$webConfigContent += '      </customHeaders>' + "`r`n"
$webConfigContent += '    </httpProtocol>' + "`r`n"
$webConfigContent += '    <security>' + "`r`n"
$webConfigContent += '      <requestFiltering>' + "`r`n"
$webConfigContent += '        <requestLimits maxAllowedContentLength="104857600" />' + "`r`n"
$webConfigContent += '      </requestFiltering>' + "`r`n"
$webConfigContent += '    </security>' + "`r`n"
$webConfigContent += '  </system.webServer>' + "`r`n"
$webConfigContent += '</configuration>'
[System.IO.File]::WriteAllText("$siteRoot\web.config", $webConfigContent, [System.Text.Encoding]::UTF8)
Write-Host "     web.config written -> $siteRoot\web.config" -ForegroundColor Green

Write-Host ""
Write-Host "[4/5] Creating IIS App Pool and Site..." -ForegroundColor Cyan

$existingSite = & "$env:windir\system32\inetsrv\appcmd.exe" list site /name:$siteName 2>$null
if ($existingSite) {
    & "$env:windir\system32\inetsrv\appcmd.exe" delete site /site.name:$siteName | Out-Null
    Write-Host "     Removed existing site: $siteName" -ForegroundColor Yellow
}
$existingPool = & "$env:windir\system32\inetsrv\appcmd.exe" list apppool /name:$appPoolName 2>$null
if ($existingPool) {
    & "$env:windir\system32\inetsrv\appcmd.exe" delete apppool /apppool.name:$appPoolName | Out-Null
}

& "$env:windir\system32\inetsrv\appcmd.exe" add apppool /name:$appPoolName
& "$env:windir\system32\inetsrv\appcmd.exe" set apppool /apppool.name:$appPoolName /managedRuntimeVersion:"" /startMode:"AlwaysRunning" /autoStart:"true"

& "$env:windir\system32\inetsrv\appcmd.exe" add site /name:$siteName /physicalPath:$siteRoot "/bindings:http/*:80:$hostName"
& "$env:windir\system32\inetsrv\appcmd.exe" set app "$siteName/" /applicationPool:$appPoolName

Write-Host "     Site '$siteName' created -> http://$hostName proxies to localhost:$nodePort" -ForegroundColor Green

Write-Host ""
Write-Host "[5/5] Testing Node.js connectivity on port $nodePort..." -ForegroundColor Cyan
try {
    $r = Invoke-WebRequest -Uri "http://localhost:$nodePort" -UseBasicParsing -TimeoutSec 5
    Write-Host "     Node.js responded: HTTP $($r.StatusCode)" -ForegroundColor Green
} catch {
    Write-Host "     Node.js not responding on port $nodePort -- ensure prod server is running." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " PROD setup complete!" -ForegroundColor Green
Write-Host " http://$hostName  -->  localhost:$nodePort" -ForegroundColor White
Write-Host " Data:  E:\AI Agent\qa-agent-platform\data\" -ForegroundColor White
Write-Host "============================================================" -ForegroundColor Cyan

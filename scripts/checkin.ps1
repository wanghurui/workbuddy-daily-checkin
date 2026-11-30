# ============================================================
# WorkBuddy daily check-in - Windows PowerShell entry point (PS 5.1+)
#
# Flow: read local token -> query status -> claim if needed -> report result
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\scripts\checkin.ps1
#
# Optional overrides:
#   $env:WB_CHECKIN_NODE="C:/path/to/node.exe"
#   $env:WB_CHECKIN_ELECTRON="C:/path/to/electron.exe"
#   $env:WB_CHECKIN_WORKBUDDY_EXE="C:/path/to/WorkBuddy.exe"
#
# Result contract: exactly one line on stdout, plus the process exit code.
#   SUCCESS - claimed credit=<n> streak_days=<n>   (exit 0)
#   SUCCESS - already checked in today            (exit 0)
#   FAILURE - <reason>                             (exit 1)
# Diagnostics go to stderr and to logs/checkin.log; they never contain the token.
# ============================================================
$ErrorActionPreference = "Continue"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DecryptJs = Join-Path $ScriptDir "decrypt-token.js"
$SkillRoot = Split-Path -Parent $ScriptDir
$LogDir = Join-Path $SkillRoot "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir "checkin.log"

function Write-Diag([string]$msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $msg"
    [Console]::Error.WriteLine($line)
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
}
function Write-Result([string]$line, [int]$code) {
    Write-Output $line
    exit $code
}

# Optional jitter, to avoid top-of-hour bursts across many machines.
if ($env:WB_CHECKIN_JITTER) {
    try {
        $max = [int]$env:WB_CHECKIN_JITTER
        if ($max -gt 0) { Start-Sleep -Seconds (Get-Random -Maximum $max) }
    } catch {}
}

function Find-Node {
    if ($env:WB_CHECKIN_NODE -and (Test-Path $env:WB_CHECKIN_NODE)) { return $env:WB_CHECKIN_NODE }
    $cands = @(
        (Get-Command node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
        (Join-Path $env:ProgramFiles "nodejs\node.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "nodejs\node.exe")
    )
    foreach ($c in $cands) { if ($c -and (Test-Path $c)) { return $c } }
    return ""
}

function Find-Electron {
    if ($env:WB_CHECKIN_ELECTRON -and (Test-Path $env:WB_CHECKIN_ELECTRON)) {
        return $env:WB_CHECKIN_ELECTRON
    }
    $cands = @(
        (Join-Path $HOME ".workbuddy\tools\electron\electron.exe"),
        (Join-Path $SkillRoot ".runtime\electron\electron.exe"),
        (Join-Path $ScriptDir "..\node_modules\electron\dist\electron.exe")
    )
    foreach ($c in $cands) { if ($c -and (Test-Path $c)) { return $c } }
    return ""
}

# ---- 1. Read the token: Node first, Electron as fallback ----
$Token = ""; $AccUid = ""; $AccDomain = ""; $EntId = ""
$NodeBin = Find-Node
if ($NodeBin) {
    try {
        $outLines = & $NodeBin $DecryptJs 2>$null
        foreach ($l in $outLines) {
            if ($l -match "^DECRYPT_RESULT:") { $Token = ($l -replace "^DECRYPT_RESULT:", "").Trim() }
            elseif ($l -match "^ACCOUNT_UID:") { $AccUid = ($l -replace "^ACCOUNT_UID:", "").Trim() }
            elseif ($l -match "^AUTH_DOMAIN:") { $AccDomain = ($l -replace "^AUTH_DOMAIN:", "").Trim() }
            elseif ($l -match "^ENTERPRISE_ID:") { $EntId = ($l -replace "^ENTERPRISE_ID:", "").Trim() }
        }
    } catch {}
}
if (-not $Token -or $Token.StartsWith("ERR")) {
    $Electron = Find-Electron
    if ($Electron) {
        # ELECTRON_RUN_AS_NODE prevents require('electron') from exposing safeStorage.
        Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        try {
            $outLines = & $Electron $DecryptJs 2>$null
            foreach ($l in $outLines) {
                if ($l -match "^DECRYPT_RESULT:") { $Token = ($l -replace "^DECRYPT_RESULT:", "").Trim() }
                elseif ($l -match "^ACCOUNT_UID:") { $AccUid = ($l -replace "^ACCOUNT_UID:", "").Trim() }
                elseif ($l -match "^AUTH_DOMAIN:") { $AccDomain = ($l -replace "^AUTH_DOMAIN:", "").Trim() }
                elseif ($l -match "^ENTERPRISE_ID:") { $EntId = ($l -replace "^ENTERPRISE_ID:", "").Trim() }
            }
        } catch {
            Write-Diag ("Electron fallback error: " + $_.Exception.Message)
        }
    }
}
if (-not $Token) {
    Write-Result "FAILURE - no token returned by the token reader; sign in to the desktop app and check the runtime paths" 1
}
if ($Token.StartsWith("ERR")) {
    Write-Result "FAILURE - token read failed: $Token" 1
}

$Api = "https://copilot.tencent.com"

# Mirror the desktop client's headers. Enterprise accounts carry extra IDs.
function Invoke-CheckinApi([string]$ApiPath) {
    $args = @(
        "-s", "-m", "15", "-w", "\n%{http_code}", "-X", "POST",
        "$Api$ApiPath",
        "-H", "Content-Type: application/json",
        "-H", "Accept: application/json",
        "-H", "Authorization: Bearer $Token",
        "-H", "X-User-Id: $AccUid"
    )
    if ($AccDomain) { $args += @("-H", "X-Domain: $AccDomain") }
    if ($EntId) { $args += @("-H", "X-Enterprise-Id: $EntId", "-H", "X-Tenant-Id: $EntId") }
    $args += @("-d", "{}")
    $raw = & curl.exe @args 2>$null
    if (-not $raw) { return @("000", "") }
    $lines = @($raw)
    $code = [string]($lines | Select-Object -Last 1)
    $body = if ($lines.Count -gt 1) { ($lines | Select-Object -First ($lines.Count - 1)) -join "" } else { "" }
    return @($code, $body)
}

# ---- 2. Query status ----
# Judge auth failures by the real HTTP status code, not by substrings in the
# response body: a random requestId may contain "401" and cause a false alarm.
$HttpCode = "000"; $Status = ""
try { $r = Invoke-CheckinApi "/v2/billing/meter/checkin-status"; $HttpCode = $r[0]; $Status = $r[1] } catch { $HttpCode = "000"; $Status = "" }
if ($HttpCode -eq "000") { Write-Result "FAILURE - network error while querying check-in status" 1 }
if ($HttpCode -eq "401" -or $HttpCode -eq "403") { Write-Result "FAILURE - token expired or unauthorized (HTTP $HttpCode); refresh the desktop login" 1 }
if ($HttpCode -ne "200") { Write-Result "FAILURE - status query returned HTTP $HttpCode" 1 }
if (-not $Status) { Write-Result "FAILURE - empty status response (HTTP $HttpCode)" 1 }

# Some versions report today_checked_in=false even after a successful claim.
# Use it only as a fast path; the authoritative check is code=10001 below.
$Checked = $false
try { $Checked = [bool]($Status | ConvertFrom-Json).data.today_checked_in } catch {}
if ($Checked) { Write-Result "SUCCESS - already checked in today" 0 }

# ---- 3. Claim ----
$HttpCode2 = "000"; $Result = ""
try { $r2 = Invoke-CheckinApi "/v2/billing/meter/daily-checkin"; $HttpCode2 = $r2[0]; $Result = $r2[1] } catch { $HttpCode2 = "000"; $Result = "" }
if ($HttpCode2 -eq "000") { Write-Result "FAILURE - network error during check-in" 1 }
if ($HttpCode2 -eq "401" -or $HttpCode2 -eq "403") { Write-Result "FAILURE - token expired or unauthorized (HTTP $HttpCode2); refresh the desktop login" 1 }
if (-not $Result) { Write-Result "FAILURE - empty check-in response (HTTP $HttpCode2)" 1 }

# HTTP 400 with code=10001 means "already claimed today": idempotent success.
if ($HttpCode2 -eq "400" -and $Result -match "10001") {
    Write-Result "SUCCESS - already checked in today" 0
}

try {
    $d = $Result | ConvertFrom-Json
    if ($d.code -eq 0) {
        Write-Result ("SUCCESS - claimed credit=" + $d.data.credit + " streak_days=" + $d.data.streak_days) 0
    } elseif ($d.code -eq 10001) {
        Write-Result "SUCCESS - already checked in today" 0
    } else {
        Write-Result ("FAILURE - check-in rejected: code=" + $d.code + " msg=" + $d.msg) 1
    }
} catch {
    Write-Result ("FAILURE - cannot parse check-in response (HTTP " + $HttpCode2 + ")") 1
}

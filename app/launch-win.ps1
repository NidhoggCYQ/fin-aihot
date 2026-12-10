param(
  [ValidateSet('start', 'stop')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'SilentlyContinue'
$RootDir = Split-Path -Parent $PSScriptRoot
$LocalDir = Join-Path $RootDir '.local'
$PidFile = Join-Path $LocalDir 'server.pid'
$LogFile = Join-Path $LocalDir 'server.log'
$ErrFile = Join-Path $LocalDir 'server.err.log'
$PackageJsonPath = Join-Path $RootDir 'package.json'
$HostName = '127.0.0.1'
$Port = 3210
$Url = "http://${HostName}:${Port}"

function Test-PortOpen {
  param([string]$TargetHost = '127.0.0.1', [int]$TargetPort = 3210)
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect($TargetHost, $TargetPort, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(250, $false)
    if ($ok -and $client.Connected) {
      $client.EndConnect($iar)
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch {
    return $false
  }
}

function Get-ExpectedVersion {
  try {
    if (Test-Path $PackageJsonPath) {
      $pkg = Get-Content -Path $PackageJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($pkg -and $pkg.version) {
        return ([string]$pkg.version).Trim()
      }
    }
  } catch {}
  return ''
}

function Get-RunningHealthVersion {
  try {
    $health = Invoke-RestMethod -Uri "$Url/api/health" -Method Get -TimeoutSec 3 -UseBasicParsing
    if ($health -and $health.version) {
      return ([string]$health.version).Trim()
    }
  } catch {}
  return ''
}

function Get-ListeningPortPids {
  param([int]$TargetPort = 3210)
  $pids = @()
  try {
    $conns = Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction Stop
    foreach ($c in $conns) {
      if ($c.OwningProcess -and $c.OwningProcess -gt 0) {
        $pids += [int]$c.OwningProcess
      }
    }
  } catch {
    try {
      $lines = & netstat.exe -ano -p tcp 2>$null
      foreach ($line in $lines) {
        if ($line -match "^\s*TCP\s+\S+:${TargetPort}\s+\S+\s+LISTENING\s+(\d+)\s*$") {
          $pids += [int]$Matches[1]
        }
      }
    } catch {}
  }
  return ($pids | Select-Object -Unique)
}

function Stop-RunningServer {
  if (Test-Path $PidFile) {
    $savedPid = (Get-Content -Path $PidFile -Raw).Trim()
    if ($savedPid -match '^\d+$') {
      Stop-Process -Id ([int]$savedPid) -Force
    }
    Remove-Item -Path $PidFile -Force
  }

  $portPids = Get-ListeningPortPids -TargetPort $Port
  foreach ($procId in $portPids) {
    $procObj = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($procObj -and $procObj.ProcessName -match '^node') {
      Stop-Process -Id $procId -Force
    }
  }

  for ($w = 0; $w -lt 20; $w++) {
    if (-not (Test-PortOpen -TargetHost $HostName -TargetPort $Port)) { break }
    Start-Sleep -Milliseconds 200
  }
}

function Start-NewServer {
  $proc = Start-Process -FilePath 'node' `
    -ArgumentList '--no-warnings', 'app/server.mjs' `
    -WorkingDirectory $RootDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $LogFile `
    -RedirectStandardError $ErrFile `
    -PassThru

  if ($proc -and $proc.Id) {
    Set-Content -Path $PidFile -Value $proc.Id -Encoding ASCII
  }

  for ($i = 0; $i -lt 32; $i++) {
    if (Test-PortOpen -TargetHost $HostName -TargetPort $Port) {
      $ver = Get-RunningHealthVersion
      if ($ver) { break }
    }
    Start-Sleep -Milliseconds 250
  }
}

if ($Action -eq 'stop') {
  Stop-RunningServer
  exit 0
}

if (-not (Test-Path $LocalDir)) {
  New-Item -ItemType Directory -Path $LocalDir -Force | Out-Null
}

$ExpectedVersion = Get-ExpectedVersion
$needStart = $true

if (Test-PortOpen -TargetHost $HostName -TargetPort $Port) {
  $runningVersion = Get-RunningHealthVersion
  if ($ExpectedVersion -and ($runningVersion -ne $ExpectedVersion)) {
    Stop-RunningServer
    $needStart = $true
  } elseif (-not $runningVersion) {
    Stop-RunningServer
    $needStart = $true
  } else {
    $needStart = $false
  }
}

if ($needStart) {
  Start-NewServer
}

Start-Process $Url

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$privateDir = Join-Path $PSScriptRoot 'private'
New-Item -ItemType Directory -Force $privateDir | Out-Null
$python = Join-Path $PSScriptRoot 'backend/.venv/Scripts/python.exe'
$cloudflared = Join-Path $env:LOCALAPPDATA 'DriveUpTools/cloudflared.exe'
$fixed = Test-Path (Join-Path $privateDir 'fixed-tunnel.enabled')
if (!$fixed -and !(Test-Path $cloudflared)) { throw 'cloudflared is missing from LOCALAPPDATA/DriveUpTools.' }

function RunningTask($pidFile, $expectedName, $expectedArgument) {
    if (!(Test-Path $pidFile)) { return $false }
    $taskPid = [int](Get-Content $pidFile)
    $process = Get-Process -Id $taskPid -ErrorAction SilentlyContinue
    $details = Get-CimInstance Win32_Process -Filter "ProcessId=$taskPid" -ErrorAction SilentlyContinue
    return $process -and $process.ProcessName -eq $expectedName -and $details.CommandLine.Contains($expectedArgument)
}

if (!(RunningTask "$privateDir/team-server.pid" 'python' 'scripts/run_team_server.py')) {
    $server = Start-Process $python -ArgumentList 'scripts/run_team_server.py' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput "$privateDir/team-server.stdout.log" -RedirectStandardError "$privateDir/team-server.stderr.log" -PassThru
    $server.Id | Set-Content "$privateDir/team-server.pid"
}
if (!$fixed -and !(RunningTask "$privateDir/team-tunnel.pid" 'cloudflared' 'http://127.0.0.1:8001')) {
    $tunnel = Start-Process $cloudflared -ArgumentList @('tunnel','--url','http://127.0.0.1:8001','--http-host-header','localhost','--protocol','http2','--no-autoupdate') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput "$privateDir/team-tunnel.stdout.log" -RedirectStandardError "$privateDir/team-tunnel.stderr.log" -PassThru
    $tunnel.Id | Set-Content "$privateDir/team-tunnel.pid"
}
$url = ''
if ($fixed) { $url = & ./START_FIXED_TUNNEL.ps1 }
for ($attempt=0; !$fixed -and $attempt -lt 30; $attempt++) {
    $log = Get-Content "$privateDir/team-tunnel.stderr.log" -Raw -ErrorAction SilentlyContinue
    $url = [regex]::Match([string]($log ?? ''),'https://[a-z0-9-]+\.trycloudflare\.com').Value
    if ($url -and (Test-Path "$privateDir/team-codes.json")) { break }
    Start-Sleep -Seconds 1
}
if ($url) {
    New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'share') | Out-Null
    $url | Set-Content (Join-Path $PSScriptRoot 'share/server-url.txt')
    $codes = Get-Content "$privateDir/team-codes.json" -Raw | ConvertFrom-Json
    $names = @{demo1='최연욱';demo2='김동현';demo3='양현경'}
    foreach ($user in @('demo1','demo2','demo3')) {
        "DriveUp 팀 테스트`n담당자: $($names[$user])`n서버 주소: $url`n본인 접속 코드: $($codes.$user)`n`n앱 [서버 연결]에서 위 두 값을 입력합니다. 본인 파일만 개별 전달합니다." | Set-Content (Join-Path $privateDir "$($names[$user])_앱접속.txt") -Encoding utf8
    }
    Write-Output "Team server: $url"
} else { Write-Output 'Tunnel is still starting. Check private/team-tunnel.stderr.log.' }
Write-Output 'Keep this PC connected and awake. Run STOP_TEAM_PREVIEW.ps1 to stop sharing.'

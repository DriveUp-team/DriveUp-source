$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
function StopTaskTree([int]$taskRootPid) {
    foreach ($child in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$taskRootPid")) {
        StopTaskTree $child.ProcessId
    }
    Stop-Process -Id $taskRootPid -ErrorAction SilentlyContinue
}
foreach ($entry in @(@('private/team-watch.pid','pwsh','WATCH_TEAM_PREVIEW.ps1'),@('private/team-tunnel.pid','cloudflared','http://127.0.0.1:8001'),@('private/team-ngrok.pid','ngrok','8001'),@('private/team-server.pid','python','scripts/run_team_server.py'))) {
    if (Test-Path $entry[0]) {
        $taskPid = [int](Get-Content $entry[0])
        $process = Get-Process -Id $taskPid -ErrorAction SilentlyContinue
        $details = Get-CimInstance Win32_Process -Filter "ProcessId=$taskPid" -ErrorAction SilentlyContinue
        if ($process -and $process.ProcessName -eq $entry[1] -and $details.CommandLine.Contains($entry[2])) {
            StopTaskTree $taskPid
        }
    }
}
Write-Output 'Team preview stopped. The original localhost development server was left running.'

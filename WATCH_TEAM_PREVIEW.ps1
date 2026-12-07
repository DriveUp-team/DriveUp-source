$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$mutex = [Threading.Mutex]::new($false, 'Local\DriveUpTeamPreviewWatch')
if (!$mutex.WaitOne(0)) { exit }
try {
    New-Item -ItemType Directory -Force private | Out-Null
    $PID | Set-Content private/team-watch.pid
    while ($true) {
        try { & ./START_TEAM_PREVIEW.ps1 | Out-Null }
        catch { 'Startup retry required.' | Set-Content private/startup-status.txt }
        Start-Sleep -Seconds 60
    }
} finally { $mutex.ReleaseMutex(); $mutex.Dispose() }

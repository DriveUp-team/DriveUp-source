$ErrorActionPreference = 'Stop'
$pwsh = (Get-Command pwsh -ErrorAction Stop).Source
$watch = Join-Path $PSScriptRoot 'WATCH_TEAM_PREVIEW.ps1'
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $startup 'DriveUp Team Server.lnk'))
$shortcut.TargetPath = $pwsh
$shortcut.Arguments = "-NoProfile -WindowStyle Hidden -File `"$watch`""
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.WindowStyle = 7
$shortcut.Save()
Start-Process $pwsh -ArgumentList "-NoProfile -WindowStyle Hidden -File `"$watch`"" -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
Write-Output 'DriveUp server will start after Windows sign-in; network failures retry every minute.'

$ErrorActionPreference = 'Stop'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'DriveUp Team Server.lnk'
if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
& (Join-Path $PSScriptRoot 'STOP_TEAM_PREVIEW.ps1')
Write-Output 'DriveUp automatic startup disabled and team server stopped.'

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$python = Join-Path $PSScriptRoot 'backend/.venv/Scripts/python.exe'
if (!(Test-Path $python)) { throw 'Prepare backend/.venv before starting.' }
& $python scripts/run_server.py

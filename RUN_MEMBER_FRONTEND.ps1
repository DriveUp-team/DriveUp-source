param(
    [Parameter(Mandatory = $true)][string]$BackendRoot,
    [ValidateRange(1024, 65535)][int]$BackendPort = 8031,
    [ValidateRange(1024, 65535)][int]$FrontendPort = 5173,
    [switch]$NativeOAuthRelay
)
$ErrorActionPreference = 'Stop'
$memberBackend = (Resolve-Path -LiteralPath $BackendRoot).Path
$memberEnv = Join-Path $memberBackend '.env'
if (-not (Test-Path -LiteralPath $memberEnv -PathType Leaf)) {
    throw 'The handoff backend root .env is required.'
}
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'frontend/.env.local') -PathType Leaf)) {
    throw 'Copy the handoff frontend.env.local into frontend/.env.local first.'
}
$env:DRIVEUP_API_PROXY = "http://127.0.0.1:$BackendPort"
$env:DRIVEUP_ACCOUNT_PROXY = $env:DRIVEUP_API_PROXY
$env:DRIVEUP_TEAM_SESSION_COOKIE = ''
$env:DRIVEUP_AUTH_ENV_FILE = $memberEnv
$env:DRIVEUP_NATIVE_OAUTH_RELAY = if ($NativeOAuthRelay) { 'true' } else { 'false' }
if ($NativeOAuthRelay -and ($BackendPort -ne 8031 -or $FrontendPort -ne 5173)) {
    throw 'The local Android OAuth build uses fixed loopback ports 8031 and 5173.'
}
$env:VITE_DRIVEUP_API_MODE = 'http'
$env:VITE_DRIVEUP_API_BASE_URL = '/'
$env:VITE_DRIVEUP_SOCIAL_AUTH = 'true'
$env:VITE_DRIVEUP_REPLAY = 'false'
$env:PORT = [string]$FrontendPort
Push-Location -LiteralPath (Join-Path $PSScriptRoot 'frontend')
try { pnpm dev } finally { Pop-Location }

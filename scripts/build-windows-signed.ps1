# Run locally on the signing workstation. The private key stays in the Windows store.
param(
    [Parameter(Mandatory=$true)]
    [ValidatePattern('^[0-9A-Fa-f]{40}$')]
    [string]$PublisherThumbprint
)
$ErrorActionPreference = 'Stop'
$config = Join-Path ([System.IO.Path]::GetTempPath()) ("airf-050-" + [Guid]::NewGuid().ToString() + ".json")
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $signing = @{ bundle = @{ windows = @{
        certificateThumbprint = $PublisherThumbprint
        digestAlgorithm = 'sha256'
    } } }
    $signing | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $config -Encoding ascii
    & npm.cmd run tauri:build -- --config $config
    if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
    & (Join-Path $PSScriptRoot 'verify-windows.ps1') -RequireSignature -PublisherThumbprint $PublisherThumbprint
} finally {
    Remove-Item -LiteralPath $config -Force -ErrorAction SilentlyContinue
    Pop-Location
}

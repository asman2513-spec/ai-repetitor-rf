param(
    [switch]$RequireSignature,
    [string]$PublisherThumbprint,
    [string]$WebRoot
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '../src-tauri/target/release'
$setup = @(Get-ChildItem (Join-Path $root 'bundle/nsis') -Filter '*.exe')
if ($setup.Count -ne 1) { throw 'Expected one NSIS installer' }
$binary = Join-Path $root 'ai-repetitor-rf.exe'
if (!(Test-Path -LiteralPath $binary)) { throw 'Missing executable' }
if ($RequireSignature) {
    if ($PublisherThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'Expected publisher fingerprint required' }
    foreach ($path in @($binary, $setup[0].FullName)) {
        $signature = Get-AuthenticodeSignature -LiteralPath $path
        if ($signature.Status -ne 'Valid') { throw 'Invalid Authenticode signature' }
        if ($signature.SignerCertificate.Thumbprint -ne $PublisherThumbprint) { throw 'Unexpected publisher' }
    }
}
$name = 'ai-repetitor-rf-0.5.0-x64-setup.exe'
$dest = Join-Path $root 'artifacts'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$path = Join-Path $dest $name
Copy-Item -LiteralPath $setup[0].FullName -Destination $path
$hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
if ($WebRoot) {
    if (!$RequireSignature) { throw 'A release site requires signature verification' }
    $url = '/downloads/' + $name
    $download = Join-Path $WebRoot ('downloads/' + $name)
    if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $hash) { throw 'Installer mismatch' }
    $scripts = @(Get-ChildItem (Join-Path $WebRoot 'assets') -Filter '*.js' -File)
    $found = $false
    foreach ($script in $scripts) {
        $js = Get-Content -Raw -LiteralPath $script.FullName
        if ($js.Contains($url) -and $js.ToLowerInvariant().Contains($hash)) { $found = $true }
    }
    if (!$found) { throw 'Web client does not reference this installer and SHA-256' }
}
Set-Content -LiteralPath ($path + '.sha256') -Value "$hash  $name" -Encoding ascii

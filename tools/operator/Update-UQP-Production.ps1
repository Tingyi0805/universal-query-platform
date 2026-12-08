# UQP first production controlled binary replacement. No SQL or service startup.
[CmdletBinding()]
param(
    [string]$PackageRoot = $PSScriptRoot,
    [string]$Target = 'C:\UQP',
    [string]$ExpectedDatabase = '',
    [switch]$VerifyOnly,
    [switch]$IConfirmProductionDeployment,
    [switch]$IConfirmDatabaseReadyAndJwtRotated
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $VerifyOnly -and (-not $IConfirmProductionDeployment -or -not $IConfirmDatabaseReadyAndJwtRotated)) { throw 'EXPLICIT_PRODUCTION_CONFIRMATION_REQUIRED' }
if ($Target.TrimEnd('\') -ine 'C:\UQP') { throw 'TARGET_PATH_MISMATCH' }
if (-not (Test-Path -LiteralPath $PackageRoot -PathType Container)) { throw 'PACKAGE_ROOT_NOT_FOUND' }
$root = (Resolve-Path -LiteralPath $PackageRoot).Path.TrimEnd('\')
if ($root -ieq $Target.TrimEnd('\') -or $root.StartsWith($Target.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'DO_NOT_EXTRACT_UPDATE_PACKAGE_INSIDE_C_UQP'
}

$required = @(
    'payload\server\dist\server.js',
    'payload\server\node_modules',
    'payload\server\package.json',
    'payload\client\dist\index.html',
    'payload\server\dist\scripts\firstProductionProvisioning.js',
    'payload\database\migrations\001_platform_identity.sql',
    'payload\database\drafts\924_dataset_security_scope_binding.sql',
    'payload\database\first-production\933_pin_query_font.sql',
    'payload/tools/sqlserver-acceptance/drafts/925/925_dataset_display_policy.sql',
    'BUILD-INFO.json',
    'SHA256SUMS.csv'
)
foreach ($path in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $path))) {
        throw "PACKAGE_REQUIRED_PATH_MISSING: $path"
    }
}
# Verify every payload file against the build's SHA256 manifest before any changes.
$manifestPath = Join-Path $root 'SHA256SUMS.csv'
$entries = @(Import-Csv -LiteralPath $manifestPath)
if ($entries.Count -lt 100) { throw 'HASH_MANIFEST_INCOMPLETE' }
$allFiles = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force |
    Where-Object { $_.FullName -ne $manifestPath })
if ($allFiles.Count -ne $entries.Count) {
    throw "PACKAGE_FILE_COUNT_MISMATCH: actual=$($allFiles.Count) manifest=$($entries.Count)"
}
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach ($entry in $entries) {
    $rel = [string]$entry.Path
    if ([string]::IsNullOrWhiteSpace($rel) -or
        $rel.StartsWith('/') -or $rel.StartsWith('\') -or
        $rel -match '(^|[\/])\.\.([\/]|$)' -or
        $rel -match '^[A-Za-z]:') { throw 'UNSAFE_MANIFEST_PATH' }
    if (-not $seen.Add($rel)) { throw "DUPLICATE_MANIFEST_PATH: $rel" }
    $f = Join-Path $root ($rel -replace '/', '\')
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "MANIFEST_FILE_MISSING: $rel" }
    $got = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($got -ne ([string]$entry.SHA256).ToLowerInvariant()) { throw "FILE_SHA256_MISMATCH: $rel" }
}
if (@(Get-ChildItem -LiteralPath (Join-Path $root 'payload') -Recurse -File -Force |
    Where-Object { $_.Name -in @('.env','.env.production','web.config') }).Count -ne 0) {
    throw 'PAYLOAD_HAS_ENV_OR_WEB_CONFIG'
}
Write-Host "UQP_PRODUCTION_HASHES_PASS:files=$($entries.Count)"
$buildInfo = Get-Content -LiteralPath (Join-Path $root 'BUILD-INFO.json') -Raw | ConvertFrom-Json
if ($buildInfo.commit -cnotmatch '^[a-f0-9]{40}$' -or $buildInfo.runId -notmatch '^\d+$') { throw 'PACKAGE_BUILD_ID_INVALID' }
if ($buildInfo.commit -cne '1f05dd1a8774022f7142037dbdbd81b27c826a07' -or $buildInfo.provisioningCommit -cne '244fa983e6c9561d3e8d8fb955c80bac719acf7a' -or $buildInfo.applicationRun -cne '47959392551' -or $buildInfo.provisioningCiRun -cne '47991691708' -or $buildInfo.releaseStatus -cne 'CONTROLLED_DEPLOYMENT_PACKAGE') { throw 'PRODUCTION_BUILD_ID_MISMATCH' }
$packageHtml = Get-Content -LiteralPath (Join-Path $root 'payload\client\dist\index.html') -Raw
$packageAssets = @([regex]::Matches($packageHtml,'(?:src|href)="/(assets/index-[A-Za-z0-9_-]+\.(?:js|css))"') | ForEach-Object { $_.Groups[1].Value })
if (@($packageAssets | Where-Object { $_ -like '*.js' }).Count -ne 1 -or @($packageAssets | Where-Object { $_ -like '*.css' }).Count -ne 1 -or ($packageAssets -join ',') -cne (@($buildInfo.assets) -join ',')) { throw 'PACKAGE_INDEX_ASSET_MISMATCH' }
foreach ($asset in $packageAssets) {
    if (-not $seen.Contains("payload/client/dist/$asset")) { throw "PACKAGE_INDEX_ASSET_MISSING:$asset" }
}
Write-Host "UQP_PRODUCTION_PACKAGE_COMMIT:$($buildInfo.commit)"
Write-Host "UQP_PRODUCTION_PACKAGE_RUN:$($buildInfo.runId)"
Write-Host "UQP_PRODUCTION_PACKAGE_ASSETS:$($packageAssets -join ',')"

if ($VerifyOnly) { Write-Host 'UQP_PRODUCTION_VERIFY_ONLY_PASS'; return }
if (-not (Test-Path -LiteralPath (Join-Path $Target 'server\dist\server.js') -PathType Leaf)) { throw 'EXISTING_SERVER_NOT_FOUND' }
if (-not (Test-Path -LiteralPath (Join-Path $Target 'client\dist\index.html') -PathType Leaf)) { throw 'EXISTING_CLIENT_NOT_FOUND' }
if (-not (Test-Path -LiteralPath (Join-Path $Target 'server\node_modules') -PathType Container)) { throw 'EXISTING_SERVER_MODULES_NOT_FOUND' }
$originalEnv = Join-Path $Target 'server\.env'
if (-not (Test-Path -LiteralPath $originalEnv -PathType Leaf)) { throw 'EXISTING_ENV_NOT_FOUND' }

$dbSettings = @(Get-Content -LiteralPath $originalEnv |
    Where-Object { $_ -match '^\s*PLATFORM_DB_DATABASE\s*=' })
if ($dbSettings.Count -ne 1) { throw 'PLATFORM_DB_DATABASE_MISSING_OR_DUPLICATE' }
$dbName = ($dbSettings[0] -split '=',2)[1].Trim().Trim('"').Trim("'")
if ($ExpectedDatabase -cnotmatch '^[A-Za-z][A-Za-z0-9_]{0,127}$' -or $ExpectedDatabase -cnotmatch '_Fresh_[A-Za-z0-9_]+$' -or $dbName -cne $ExpectedDatabase) { throw 'NEW_DATABASE_CONFIG_MISMATCH' }
$portSettings=@(Get-Content -LiteralPath $originalEnv | Where-Object { $_ -match '^\s*PORT\s*=' })
if ($portSettings.Count -ne 1 -or ($portSettings[0] -split '=',2)[1].Trim().Trim('"').Trim("'") -ne '3200') { throw 'PORT_CONFIG_MISMATCH' }
$oldEnvHash=(Get-FileHash -LiteralPath $originalEnv -Algorithm SHA256).Hash


# Do not kill all node processes, as other systems use the same machine.
if (@(Get-NetTCPConnection -LocalPort 3200 -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {
    throw 'PORT_3200_BUSY: stop only the existing UQP server via the original method'
}

# Backup binaries only; no .env, SQL credentials, port, DB, or runtime flags changed.
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$backup = "C:\UQP_Backup\Production-before-$stamp"
if (Test-Path -LiteralPath $backup) { throw 'BACKUP_ALREADY_EXISTS' }
$parts = @(
    @{ Relative='server\dist'; Saved='server_dist' },
    @{ Relative='server\node_modules'; Saved='server_node_modules' },
    @{ Relative='client\dist'; Saved='client_dist' }
)
New-Item -ItemType Directory -Force -Path $backup | Out-Null
$oldPackage = Join-Path $Target 'server\package.json'
$oldPackageBackup = Join-Path $backup 'server_package.json'
if (!(Test-Path -LiteralPath $oldPackage -PathType Leaf)) { throw 'EXISTING_PACKAGE_JSON_REQUIRED' }
Copy-Item -LiteralPath $oldPackage -Destination $oldPackageBackup
$reference='tools/sqlserver-acceptance/drafts/925/925_dataset_display_policy.sql'
$refDest=Join-Path $Target $reference
$refSaved=Join-Path $backup '925_runtime_reference.sql'
$refExisted=Test-Path -LiteralPath $refDest -PathType Leaf
if ($refExisted) { Copy-Item -LiteralPath $refDest -Destination $refSaved }
$refTouched=$false
$backed = New-Object 'System.Collections.Generic.List[string]'
try {
    foreach ($part in $parts) {
        $src = Join-Path $Target $part.Relative
        if (-not (Test-Path -LiteralPath $src -PathType Container)) { throw "TARGET_PATH_MISSING: $src" }
        Move-Item -LiteralPath $src -Destination (Join-Path $backup $part.Saved)
        [void]$backed.Add($part.Relative)
    }
    foreach ($part in $parts) {
        $src = Join-Path $root ("payload\" + $part.Relative)
        $dst = Join-Path $Target $part.Relative
        Copy-Item -LiteralPath $src -Destination $dst -Recurse
    }
    Copy-Item -LiteralPath (Join-Path $root 'payload\server\package.json') -Destination $oldPackage -Force
    New-Item -ItemType Directory -Force (Split-Path -Parent $refDest) | Out-Null
    $refTouched=$true
    Copy-Item -LiteralPath (Join-Path $root "payload/$reference") -Destination $refDest -Force
    if ((Get-FileHash -LiteralPath $refDest -Algorithm SHA256).Hash -cne (Get-FileHash -LiteralPath (Join-Path $root "payload/$reference") -Algorithm SHA256).Hash) { throw 'INSTALLED_925_REFERENCE_MISMATCH' }
    $webConfig = Join-Path $backup 'client_dist\web.config'
    if (Test-Path -LiteralPath $webConfig -PathType Leaf) {
        Copy-Item -LiteralPath $webConfig -Destination (Join-Path $Target 'client\dist\web.config') -Force
        Write-Host 'UQP_PRODUCTION_WEB_CONFIG_PRESERVED'
    }
    foreach ($testPath in @('server\dist\server.js','client\dist\index.html','server\.env')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Target $testPath) -PathType Leaf)) {
            throw "UPDATED_REQUIRED_FILE_MISSING: $testPath"
        }
    }
    foreach ($relative in @('index.html') + $packageAssets) {
        $source = Join-Path $root ("payload\client\dist\" + $relative)
        $installed = Join-Path $Target ("client\dist\" + $relative)
        if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -cne (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash) { throw "INSTALLED_CLIENT_HASH_MISMATCH:$relative" }
    }
    if ((Get-FileHash -LiteralPath $originalEnv -Algorithm SHA256).Hash -cne $oldEnvHash) { throw 'ENV_CHANGED_DURING_UPDATE' }
    foreach ($entry in $entries) {
        $rel=[string]$entry.Path
        if ($rel -match '^payload/(server/(dist/|node_modules/|package\.json$)|client/dist/)') {
            $installed=Join-Path $Target $rel.Substring(8)
            if (!(Test-Path -LiteralPath $installed -PathType Leaf) -or (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -ine [string]$entry.SHA256) { throw "INSTALLED_FILE_MISMATCH:$rel" }
        }
    }
    Write-Host 'UQP_PRODUCTION_INSTALLED_CLIENT_ASSETS_PASS'
    Write-Host 'UQP_PRODUCTION_BINARY_UPDATE_PASS'
    Write-Host 'UQP_PRODUCTION_EXISTING_ENV_PRESERVED'
    Write-Host 'UQP_PRODUCTION_APPROVED_PORT_DB_PRESERVED'
    Write-Host "BACKUP_PATH:$backup"
    Write-Host 'NEXT: verify DB and configuration, then start UQP only with operator approval'
    Write-Host 'IIS_NEXT: verify UQP site path and dedicated UQP pool; restart only that site/pool in the approved maintenance window; confirm HTTPS index asset names above. Do not use iisreset.'
    Write-Host 'IIS_REWRITE_NEXT: preserved web.config must include workstation in SPA navigation allowlist.'
} catch {
    Write-Warning "Update failed. Restoring original binaries: $($_.Exception.Message)"
    foreach ($part in $parts) {
        if ($backed.Contains($part.Relative)) {
            $dst = Join-Path $Target $part.Relative
            $saved = Join-Path $backup $part.Saved
            if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
            if (Test-Path -LiteralPath $saved) { Move-Item -LiteralPath $saved -Destination $dst }
        }
    }
    if ($refTouched) {
        if ($refExisted) { Copy-Item -LiteralPath $refSaved -Destination $refDest -Force }
        elseif (Test-Path -LiteralPath $refDest -PathType Leaf) { Remove-Item -LiteralPath $refDest -Force }
    }
    if (Test-Path -LiteralPath $oldPackageBackup) {
        Copy-Item -LiteralPath $oldPackageBackup -Destination $oldPackage -Force
    }
    throw
}

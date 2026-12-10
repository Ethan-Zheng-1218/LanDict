param([switch]$SkipAppBuild,[switch]$SkipAssets,[switch]$TestPackage)
$ErrorActionPreference='Stop'
$projectRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$buildDirectory=Join-Path $projectRoot 'src-tauri/target/installer-preview'
$assetsDirectory=Join-Path $buildDirectory 'assets'
$appVersion=(Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
$tauriVersion=(Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
$cargoText=Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/Cargo.toml') -Raw
$lockText=Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/Cargo.lock') -Raw
$cargoVersion=[regex]::Match($cargoText,'(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
$lockVersion=[regex]::Match($lockText,'name = "landict"\r?\nversion = "([^"]+)"').Groups[1].Value
if (-not $appVersion -or @($tauriVersion,$cargoVersion,$lockVersion | Where-Object { $_ -ne $appVersion }).Count) {
    throw 'Release versions differ. Update package.json, Cargo.toml, Cargo.lock and tauri.conf.json together.'
}
$releaseSetup=Join-Path $projectRoot "src-tauri/target/release/bundle/nsis/LanDict_${appVersion}_x64-setup.exe"
if (-not $TestPackage -and (Test-Path -LiteralPath $releaseSetup)) {
    throw "LanDict $appVersion already has an installer. Increment the application version before building a new release."
}
Write-Host "Building LanDict $appVersion (settings read the same package version)."
New-Item -ItemType Directory -Path $buildDirectory -Force | Out-Null
Push-Location $projectRoot
try {
    # A leftover installer from an earlier test keeps the plugin DLL locked; close those first.
    Get-Process -Name 'LanDict*' -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_.Path -like '*bundle\nsis\*' -or $_.Path -like '*installer-preview*') { Stop-Process -Id $_.Id -Force }
    }
    if (-not $SkipAssets) { & (Join-Path $PSScriptRoot 'prepare-assets.ps1') -OutputDirectory $assetsDirectory }
    foreach ($asset in @('paper.png','app-icon.png','brand.png','wordmark.png','check.png','clouds.png','cloud.png','earth.png','earth-core.png','earth-outline.png','complete.png','progress-texture.png','installer.ico')+(0..23 | ForEach-Object {"sheep-run-$_.png"})) {
        if (-not (Test-Path -LiteralPath (Join-Path $assetsDirectory $asset))) {throw "Missing native installer asset: $asset"}
    }
    & rustc --crate-type cdylib --crate-name landict_installer_ui --target i686-pc-windows-msvc --edition 2021 (Join-Path $projectRoot 'src-tauri/windows/installer-ui/src/lib.rs') -O -C panic=abort -C target-feature=+crt-static -o (Join-Path $buildDirectory 'landict_installer_ui.dll')
    if ($LASTEXITCODE -ne 0) {throw 'Native installer module failed to compile'}
    & rustc --target i686-pc-windows-msvc --edition 2021 (Join-Path $projectRoot 'src-tauri/windows/installer-cleanup.rs') -O -C panic=abort -C target-feature=+crt-static -o (Join-Path $buildDirectory 'landict-cleanup.exe')
    if ($LASTEXITCODE -ne 0) {throw 'Installer cleanup helper failed to compile'}
    if (-not $SkipAppBuild) {
        & pnpm tauri build --no-bundle
        if ($LASTEXITCODE -ne 0) {throw 'LanDict release application build failed'}
    }
    # Verify lightweight bootstrap assets required for background local-translation setup.
    $payload=Join-Path $projectRoot 'src-tauri/target/local-translation'
    foreach ($relative in @('MODEL-LICENSE.txt','runtime/concrt140.dll','runtime/msvcp140.dll','runtime/msvcp140_1.dll','runtime/msvcp140_2.dll','runtime/msvcp140_atomic_wait.dll','runtime/msvcp140_codecvt_ids.dll','runtime/vcruntime140.dll','runtime/vcruntime140_1.dll')) {
        $path=Join-Path $payload $relative
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or (Get-Item -LiteralPath $path).Length -eq 0) { throw "Incomplete local translation bootstrap asset: $relative" }
    }
    $releaseBinary=Join-Path $projectRoot 'src-tauri/target/release/landict.exe'
    $binaryVersion=(Get-Item -LiteralPath $releaseBinary).VersionInfo.ProductVersion
    if ($binaryVersion -ne $appVersion) { throw "Release binary version $binaryVersion does not match $appVersion. Rebuild without -SkipAppBuild." }
    $baseConfig=Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
    if ($baseConfig.bundle.resources.'../tools/local-translation/prepare-background.ps1' -ne 'local-translation-bootstrap/prepare.ps1') { throw 'Release must bundle the local-translation bootstrap script.' }
    $config='src-tauri/tauri.installer.conf.json'
    $installerConfig=Get-Content -LiteralPath (Join-Path $projectRoot $config) -Raw | ConvertFrom-Json
    if ($installerConfig.bundle.windows.webviewInstallMode.type -ne 'downloadBootstrapper') { throw 'Release must use downloadBootstrapper for WebView2.' }
    if ($TestPackage) {
        # Same template and release payload; separate product keys and shortcuts for host smoke tests.
        $testConfig=Get-Content -LiteralPath (Join-Path $projectRoot $config) -Raw | ConvertFrom-Json
        $testConfig | Add-Member productName 'LanDict Installer Test'
        $testConfig | Add-Member identifier 'com.pudict.installer-test'
        $testConfig.bundle.windows.nsis.startMenuFolder='LanDict Installer Test'
        $config=Join-Path $buildDirectory 'tauri-test.conf.json'
        $testConfig | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $config -Encoding utf8NoBOM
    }
    $previousBuild=$env:LANDICT_INSTALLER_BUILD
    $env:LANDICT_INSTALLER_BUILD=$buildDirectory
    try {
        # Bundling uses the already installed, lockfile-pinned CLI; it does not install dependencies.
        & node (Join-Path $projectRoot 'node_modules/@tauri-apps/cli/tauri.js') bundle --bundles nsis --config $config
        if ($LASTEXITCODE -ne 0) {throw 'LanDict NSIS bundling failed'}
        $setupName=if ($TestPackage) { "LanDict Installer Test_${appVersion}_x64-setup.exe" } else { "LanDict_${appVersion}_x64-setup.exe" }
        $setup=Join-Path $projectRoot "src-tauri/target/release/bundle/nsis/$setupName"
        if (-not (Test-Path -LiteralPath $setup -PathType Leaf)) { throw "Installer not produced: $setup" }
        $hash=(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
        [IO.File]::WriteAllText("$setup.sha256", "$hash  $setupName`n", [Text.UTF8Encoding]::new($false))
        Write-Host "Installer: $setup"
        Write-Host "SHA256: $hash"
    } finally {$env:LANDICT_INSTALLER_BUILD=$previousBuild}
} finally {Pop-Location}

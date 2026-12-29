$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$numericVersion = $version -replace '-beta\.\d+$', ''
$base = "Agent-Hub-$version-win-x64"
$zip = (Resolve-Path "dist/$base.zip").Path
$exe = (Resolve-Path "dist/$base-Setup.exe").Path
$dir = Join-Path $env:RUNNER_TEMP 'Agent Hub 测试'
$env:AGENT_HUB_HOME = Join-Path $env:RUNNER_TEMP 'isolated-hub 用户'
$null = New-Item $env:AGENT_HUB_HOME -ItemType Directory
$sentinel = Join-Path $env:AGENT_HUB_HOME '保留 数据.txt'
Set-Content -LiteralPath $sentinel -NoNewline -Value 'keep'
function Assert-HubData {
    if ((Get-Content -LiteralPath $sentinel -Raw) -ne 'keep') { throw 'User data changed' }
}

function Wait-HubWindow($app) {
    for ($i = 0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 500
        $app.Refresh()
        if ($app.HasExited) { throw "App exited with $($app.ExitCode)" }
        if ($app.MainWindowHandle -ne 0 -and $app.Responding -and $app.MainWindowTitle -match 'Agent Hub') {
            Write-Host "Window ready: $($app.MainWindowTitle)"
            return
        }
    }
    throw 'No responding desktop window'
}
function Start-HubWindow([string]$folder) {
    $binary = Join-Path $folder 'Agent Hub.exe'
    if (!(Test-Path $binary)) { throw "Missing launcher $binary" }
    $icon = Join-Path $folder 'resources\tray.png'
    if ((Get-FileHash $icon).Hash -ne (Get-FileHash 'desktop/public/icon.png').Hash) { throw 'Missing or invalid tray icon' }
    $modules = Join-Path $folder 'resources\app.asar.unpacked\dist-electron'
    foreach ($file in @('workspace-index.cjs', 'pty\lib\index.js')) {
        if (!(Test-Path -LiteralPath (Join-Path $modules $file) -PathType Leaf)) { throw "Missing $file" }
    }
    if (!(Get-ChildItem -LiteralPath (Join-Path $modules 'pty') -Recurse -File -Filter 'conpty.node')) {
        throw 'Missing Windows terminal binding'
    }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
    Write-Host "Launching $binary, $($info.ProductVersion)"
    if ($info.ProductVersion -ne $numericVersion -and $info.ProductVersion -ne "$numericVersion.0") { throw 'Version mismatch' }
    $app = Start-Process -PassThru -FilePath $binary -ArgumentList '--force-renderer-accessibility'
    Wait-HubWindow $app
    return $app
}
function Close-HubWindow($app) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(10000)) { $app.Kill(); throw 'App failed to exit' }
}
$portable = Join-Path $env:RUNNER_TEMP 'Agent Hub 便携版'
Expand-Archive -Path $zip -DestinationPath $portable
$portableFile = Join-Path $portable '保留 笔记.txt'
Set-Content -LiteralPath $portableFile -NoNewline -Value 'user note'
$stage = Join-Path $portable '.agent-hub-update-test'
function Assert-HubCleanup {
    if (Get-ChildItem -LiteralPath $stage -Directory -Force) { throw 'Unexpected extraction or rollback directory' }
    if ((Get-Content -LiteralPath $portableFile -Raw) -ne 'user note') { throw 'Portable files changed' }
    Assert-HubData
}
$null = New-Item $stage -ItemType Directory
Copy-Item $zip (Join-Path $stage 'update.zip')
$helper = Join-Path $stage 'AgentHubUpdate.exe'
Copy-Item (Join-Path $portable 'resources\AgentHubUpdate.exe') $helper
$digest = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
& $helper verify $stage $numericVersion $digest
if ($LASTEXITCODE -ne 0) { throw 'Windows update verification failed' }
& $helper verify $stage $numericVersion ('0' * 64)
if ($LASTEXITCODE -eq 0) { throw 'Invalid digest accepted' }
$global:LASTEXITCODE = 0
Assert-HubCleanup
Write-Host 'Corrupted update was rejected.'

# Exercise the real updater. A held file simulates another process preventing replacement.
function Test-HubSwap([bool]$locked) {
    $app = Start-HubWindow $portable
    $start = [Diagnostics.ProcessStartInfo]::new($helper)
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.WorkingDirectory = $stage
    foreach ($arg in @($app.Id, $stage, $numericVersion, $digest)) { $start.ArgumentList.Add([string]$arg) }
    $updater = [Diagnostics.Process]::Start($start)
    $ready = $updater.StandardOutput.ReadLineAsync()
    if (!$ready.Wait(90000) -or $ready.Result -ne 'ready') { throw 'Update preparation failed' }
    $lock = $null
    try {
        if ($locked) { $lock = [IO.File]::OpenRead((Join-Path $portable 'icudtl.dat')) }
        Close-HubWindow $app
        if (!$updater.WaitForExit(90000)) { throw 'Update did not complete' }
    } finally {
        if ($lock) { $lock.Dispose() }
    }
    if (($updater.ExitCode -ne 0) -ne $locked) { throw "Unexpected update exit code $($updater.ExitCode)" }
    for ($i = 0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 500
        $restarted = Get-Process -Name 'Agent Hub' -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq (Join-Path $portable 'Agent Hub.exe') } |
            Select-Object -First 1
        if ($restarted) { break }
    }
    if (!$restarted) { throw 'Application was not relaunched' }
    Wait-HubWindow $restarted
    Close-HubWindow $restarted
    Assert-HubCleanup
    Write-Host "Update and relaunch verified. Rollback = $locked"
}
Test-HubSwap $true
Test-HubSwap $false
$proc = Start-Process -PassThru -Wait -FilePath $exe -ArgumentList "/S /D=$dir"
if ($proc.ExitCode -ne 0) { throw 'Installation failed' }
Close-HubWindow (Start-HubWindow $dir)
$uninstall = Join-Path $dir 'Uninstall Agent Hub.exe'
$proc = Start-Process -PassThru -Wait -FilePath $uninstall -ArgumentList '/S'
if ($proc.ExitCode -ne 0) { throw 'Uninstall failed' }
for ($i = 0; $i -lt 30 -and (Test-Path (Join-Path $dir 'Agent Hub.exe')); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path (Join-Path $dir 'Agent Hub.exe')) { throw 'Launcher still present after uninstall' }
Assert-HubData
Write-Host 'Windows installer and portable smoke checks completed.'

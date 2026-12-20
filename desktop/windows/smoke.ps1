$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$base = "Agent-Hub-$version-win-x64"
$zip = (Resolve-Path "dist/$base.zip").Path
$exe = (Resolve-Path "dist/$base-Setup.exe").Path
$dir = Join-Path $env:RUNNER_TEMP 'Agent Hub 测试'
$env:AGENT_HUB_HOME = Join-Path $env:RUNNER_TEMP 'isolated-hub'
$ErrorActionPreference = 'Stop'
function Test-HubWindow([string]$folder) {
    $binary = Join-Path $folder 'Agent Hub.exe'
    if (!(Test-Path $binary)) { throw 'Missing launcher' }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
    if ($info.ProductVersion -ne $version -and $info.ProductVersion -ne "$version.0") { throw 'Version mismatch' }
    $app = Start-Process -PassThru -FilePath $binary -ArgumentList '--force-renderer-accessibility'
    try {
        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep -Milliseconds 500
            $app.Refresh()
            if ($app.HasExited) { throw "App exited with $($app.ExitCode)" }
            if ($app.MainWindowHandle -ne 0 -and $app.Responding -and $app.MainWindowTitle -match 'Agent Hub') { break }
        }
        if ($app.MainWindowHandle -eq 0 -or !$app.Responding) { throw 'No responding desktop window' }
        Write-Host "Window ready: $($app.MainWindowTitle), $($info.ProductVersion)"
    } finally {
        if (!$app.HasExited) {
            $null = $app.CloseMainWindow()
            if (!$app.WaitForExit(10000)) { $app.Kill(); throw 'App failed to exit' }
        }
    }
}
$portable = Join-Path $env:RUNNER_TEMP 'Portable'
Expand-Archive -Path $zip -DestinationPath $portable
Test-HubWindow $portable
$stage = Join-Path $portable '.agent-hub-update-test'
$null = New-Item $stage -ItemType Directory
Copy-Item $zip (Join-Path $stage 'update.zip')
$helper = Join-Path $portable 'resources\AgentHubUpdate.exe'
& $helper verify $stage $version (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($LASTEXITCODE -ne 0) { throw 'Windows update verification failed' }
& $helper verify $stage $version ('0' * 64)
if ($LASTEXITCODE -eq 0) { throw 'Invalid digest accepted' }
$global:LASTEXITCODE = 0
$proc = Start-Process -PassThru -Wait -FilePath $exe -ArgumentList "/S /D=$dir"
if ($proc.ExitCode -ne 0) { throw 'Installation failed' }
Test-HubWindow $dir
$uninstall = Join-Path $dir 'Uninstall Agent Hub.exe'
$proc = Start-Process -PassThru -Wait -FilePath $uninstall -ArgumentList '/S'
if ($proc.ExitCode -ne 0) { throw 'Uninstall failed' }
Write-Host 'Windows installer and portable smoke checks completed.'

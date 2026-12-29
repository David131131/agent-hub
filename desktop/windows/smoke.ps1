#requires -Version 7.0
# This test installs, starts and uninstalls a real package on a disposable
# Windows x64 runner. The application fixtures are all local and synthetic.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64' -or
    !$env:RUNNER_TEMP -or !(Test-Path -LiteralPath $env:RUNNER_TEMP -PathType Container)) {
    throw 'Run on a disposable Windows x64 runner with RUNNER_TEMP set.'
}
if (Get-Process -Name 'Agent Hub' -ErrorAction SilentlyContinue) { throw 'Agent Hub is already running.' }
$version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
if ($version -cnotmatch '^\d+\.\d+\.\d+(-(beta|rc)\.\d+)?$') { throw 'Unsupported version' }
$numericVersion = $version -creplace '-(beta|rc)\.\d+$', ''
$base = "Agent-Hub-$version-win-x64"
$zip = (Resolve-Path -LiteralPath "dist/$base.zip").Path
$exe = (Resolve-Path -LiteralPath "dist/$base-Setup.exe").Path
$runtimeHash = (Get-Content -LiteralPath desktop/node-runtime.json -Raw | ConvertFrom-Json).windowsSha256.x64
$root = Join-Path $env:RUNNER_TEMP ('ah-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
$null = New-Item -ItemType Directory -Path $root
$dir = Join-Path $root 'Agent Hub 测试'
$env:AGENT_HUB_HOME = Join-Path $root 'isolated-hub 用户'
$env:npm_config_offline = 'true'
$desktopData = Join-Path $root '桌面 Profile'
$project = Join-Path $root '示例 代码'
$null = New-Item -ItemType Directory -Path $env:AGENT_HUB_HOME, $desktopData, $project
$agents = @{}
foreach ($member in @('claude', 'codex', 'gemini', 'kimi', 'dsh')) {
    $agents[$member] = @{ bin = (Join-Path $root "no-cli-$member.exe") }
}
@{ agents = $agents; projectsDir = $project } | ConvertTo-Json -Depth 4 |
    Set-Content -LiteralPath (Join-Path $env:AGENT_HUB_HOME 'config.json') -Encoding utf8NoBOM

# Byte-for-byte checks across validation, rollback, upgrade, install and uninstall.
# This includes separate Hub data, editor recovery and project directories.
$preserved = @{}
function Add-HubFixture([string]$folder, [string]$file, [string]$value) {
    $path = Join-Path $folder $file
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
    Set-Content -LiteralPath $path -NoNewline -Encoding utf8NoBOM -Value $value
    $preserved[$path] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
}
$key = 'a' * 64
$id = [guid]::NewGuid().ToString()
$draft = @{
    key = $key; id = $id; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    path = 'notes.md'; revision = $null; text = '尚未保存的草稿'
} | ConvertTo-Json
$chat = @{
    conversationId = $id; meetingEnabled = $false; askBeforeRun = $true; runId = $null; runMode = $null
    liveTasks = @(); runWarnings = @()
    messages = @(@{ id = 'first'; role = 'user'; content = '保留的对话'; timestamp = '2026-12-20T01:01:00Z' })
} | ConvertTo-Json -Depth 4
Add-HubFixture $desktopData "editor-local-v1\$key.$id.edit" $draft
Add-HubFixture $env:AGENT_HUB_HOME "workspaces\$key.media\$id\$id.txt" '附件'
Add-HubFixture $env:AGENT_HUB_HOME "workspaces\$key.json" $chat
Add-HubFixture $env:AGENT_HUB_HOME 'worktrees\sample\20261220-010100-abcd\work\notes.md' '候选版本'
Add-HubFixture $project 'notes.md' '原始版本'
function Assert-HubData {
    foreach ($path in $preserved.Keys) {
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $preserved[$path]) {
            throw 'An upgrade or installation changed protected data'
        }
    }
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
function Assert-HubPackage([string]$folder) {
    $binary = Join-Path $folder 'Agent Hub.exe'
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw "Missing launcher $binary" }
    $resources = Join-Path $folder 'resources'
    $versionFile = Join-Path $resources 'agent-hub-version.txt'
    $declared = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($versionFile))
    if ($declared -cne $version) { throw 'Wrong packaged version or prerelease number' }
    foreach ($part in @('app.asar', 'AgentHubUpdate.exe', 'notices\LICENSE.txt', 'notices\THIRD_PARTY_NOTICES.txt',
                        'notices\Electron.txt', 'notices\LICENSES.chromium.html', 'notices\Node.txt')) {
        if ((Get-Item -LiteralPath (Join-Path $resources $part)).Length -le 0) { throw "Missing or empty $part" }
    }
    if ((Get-FileHash -LiteralPath (Join-Path $resources 'node-runtime.zip') -Algorithm SHA256).Hash -ne $runtimeHash) {
        throw 'Embedded Node.js package checksum mismatch'
    }
    $icon = Join-Path $folder 'resources\tray.png'
    if ((Get-FileHash -LiteralPath $icon).Hash -ne (Get-FileHash 'desktop/public/icon.png').Hash) { throw 'Missing or invalid tray icon' }
    $modules = Join-Path $folder 'resources\app.asar.unpacked\dist-electron'
    foreach ($file in @('workspace-index.cjs', 'pty\lib\index.js')) {
        $packaged = (Get-FileHash -LiteralPath (Join-Path $modules $file)).Hash
        $built = (Get-FileHash -LiteralPath (Join-Path 'desktop/dist-electron' $file)).Hash
        if ($packaged -cne $built) { throw "Unexpected unpacked file $file" }
    }
    if (!(Get-ChildItem -LiteralPath (Join-Path $modules 'pty') -Recurse -File -Filter 'conpty.node')) {
        throw 'Missing Windows terminal binding'
    }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
    if ($info.ProductName -cne 'Agent Hub' -or $info.ProductVersion -cnotin @($numericVersion, "$numericVersion.0", $version)) {
        throw 'Version mismatch'
    }
    Write-Host "Validated Agent Hub $declared, PE version $($info.ProductVersion)"
}
function Start-HubWindow([string]$folder) {
    Assert-HubPackage $folder
    $binary = Join-Path $folder 'Agent Hub.exe'
    $flags = '--disable-background-networking --force-renderer-accessibility --user-data-dir="' + $desktopData + '"'
    $app = Start-Process -PassThru -FilePath $binary -ArgumentList $flags
    Wait-HubWindow $app
    return $app
}
function Close-HubWindow($app) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(10000)) { $app.Kill(); throw 'App failed to exit' }
}
$portable = Join-Path $root 'Agent Hub 便携版'
Expand-Archive -LiteralPath $zip -DestinationPath $portable
Assert-HubPackage $portable
$portableFile = Join-Path $portable '保留 笔记.txt'
Set-Content -LiteralPath $portableFile -NoNewline -Value 'user note'
$stage = Join-Path $portable '.agent-hub-update-test'
function Assert-HubCleanup {
    if (Get-ChildItem -LiteralPath $stage -Directory -Force) { throw 'Unexpected extraction or rollback directory' }
    if ((Get-Content -LiteralPath $portableFile -Raw) -ne 'user note') { throw 'Portable files changed' }
    Assert-HubData
}
$null = New-Item $stage -ItemType Directory
Copy-Item -LiteralPath $zip -Destination (Join-Path $stage 'update.zip')
$helper = Join-Path $stage 'AgentHubUpdate.exe'
Copy-Item (Join-Path $portable 'resources\AgentHubUpdate.exe') $helper
$digest = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
& $helper verify $stage $version $digest
if ($LASTEXITCODE -ne 0) { throw 'Windows update verification failed' }
Assert-HubCleanup
& $helper verify $stage $version ('0' * 64)
if ($LASTEXITCODE -eq 0) { throw 'Invalid digest accepted' }
Assert-HubCleanup
# The PE version alone can be identical for different prereleases.
foreach ($channel in @('beta', 'rc')) {
    $wrong = "$numericVersion-$channel.1"
    if ($wrong -ceq $version) { $wrong = "$numericVersion-$channel.2" }
    & $helper verify $stage $wrong $digest
    if ($LASTEXITCODE -eq 0) { throw "Unexpected prerelease $wrong accepted" }
    Assert-HubCleanup
}
$global:LASTEXITCODE = 0
Write-Host 'Corrupt digest and mismatched beta/rc numbers were rejected.'

# Exercise the real updater. A held file simulates another process preventing replacement.
function Test-HubSwap([bool]$locked) {
    $app = Start-HubWindow $portable
    $start = [Diagnostics.ProcessStartInfo]::new($helper)
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.WorkingDirectory = $stage
    foreach ($arg in @($app.Id, $stage, $version, $digest)) { $start.ArgumentList.Add([string]$arg) }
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
    Assert-HubPackage $portable
    Assert-HubCleanup
    Write-Host "Update and relaunch verified. Rollback = $locked"
}
Test-HubSwap $true
Test-HubSwap $false
$proc = Start-Process -PassThru -Wait -FilePath $exe -ArgumentList "/S /D=$dir"
if ($proc.ExitCode -ne 0) { throw 'Installation failed' }
Assert-HubData
Close-HubWindow (Start-HubWindow $dir)
Assert-HubData
$uninstall = Join-Path $dir 'Uninstall Agent Hub.exe'
$proc = Start-Process -PassThru -Wait -FilePath $uninstall -ArgumentList '/S'
if ($proc.ExitCode -ne 0) { throw 'Uninstall failed' }
for ($i = 0; $i -lt 30 -and (Test-Path (Join-Path $dir 'Agent Hub.exe')); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path (Join-Path $dir 'Agent Hub.exe')) { throw 'Launcher still present after uninstall' }
Assert-HubData
Write-Host 'Windows installer and portable smoke checks completed.'

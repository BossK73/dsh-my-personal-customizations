[CmdletBinding()]
param(
    [string]$DshHome = '',
    [string]$DshInstallDir = '',
    [switch]$NoLaunch,
    [switch]$SkipProcessCheck,
    [switch]$SkipAgents
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$bundleSpecs = @(
    @{ Name = '@local/dsh-plugin-update-watch'; Source = (Join-Path $repoRoot 'plugins\dsh-plugin-update-watch') },
    @{ Name = '@local/dsh-review-wrap-default'; Source = (Join-Path $repoRoot 'plugins\dsh-review-wrap-default') },
    @{ Name = '@local/dsh-windows-powershell-5.1-syntax-precheck'; Source = (Join-Path $repoRoot 'plugins\dsh-windows-powershell-5.1-syntax-precheck') },
    @{ Name = '@local/dsh-ptc-compaction-threshold'; Source = (Join-Path $repoRoot 'plugins\dsh-ptc-compaction-threshold') },
    @{ Name = '@local/dsh-windows-powershell-5.1-runtime'; Source = (Join-Path $repoRoot 'plugins\dsh-windows-powershell-5.1-runtime') },
    @{ Name = '@local/dsh-compaction-recent-turns-guard'; Source = (Join-Path $repoRoot 'plugins\dsh-compaction-recent-turns-guard') },
    @{ Name = '@local/dsh-zword-control'; Source = (Join-Path $repoRoot 'plugins\dsh-zword-control') }
)
foreach ($bundle in $bundleSpecs) {
    if (-not (Test-Path -LiteralPath (Join-Path $bundle.Source 'package.json'))) {
        throw "Bundle source is missing: $($bundle.Source). Run this script from the extracted repository."
    }
}

if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = $env:DSH_HOME }
if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
if (-not (Test-Path -LiteralPath $DshHome)) {
    throw "DSH home was not found: $DshHome. Start DSH Desktop once and close it before installing."
}
$DshHome = (Resolve-Path -LiteralPath $DshHome).Path
$profileDir = Join-Path (Join-Path $DshHome 'profiles') 'desktop'
$profilePkg = Join-Path $profileDir 'package.json'
if (-not (Test-Path -LiteralPath $profilePkg)) {
    throw "Desktop profile not initialized: $profileDir. Start DSH Desktop once, close it completely, then run this script again."
}

$electronCandidates = @()
if (-not [string]::IsNullOrWhiteSpace($env:DSH_NODE_EXECUTABLE)) { $electronCandidates += $env:DSH_NODE_EXECUTABLE }
if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { $electronCandidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe') }
if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) { $electronCandidates += (Join-Path $env:ProgramFiles 'DeepSeek Harness\DeepSeek Harness.exe') }
$electron = $null
foreach ($candidate in $electronCandidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $electron = $candidate; break }
}
if ($null -eq $electron) {
    throw 'DeepSeek Harness.exe was not found. Pass -DshInstallDir pointing at ...\resources\app.asar\dsh.'
}

if ([string]::IsNullOrWhiteSpace($DshInstallDir)) {
    if (-not [string]::IsNullOrWhiteSpace($env:DSH_INSTALL_DIR)) { $DshInstallDir = $env:DSH_INSTALL_DIR }
}
$cliCandidates = @()
if (-not [string]::IsNullOrWhiteSpace($DshInstallDir)) {
    $candidateDir = $DshInstallDir.TrimEnd('\', '/')
    if ($candidateDir -like '*\@deepseek-ai\dsh') {
        $cliCandidates += (Join-Path (Split-Path -Parent $candidateDir) 'dsh-desktop-host\lib\cli.js')
    } else {
        $cliCandidates += (Join-Path $candidateDir 'node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js')
    }
}
$cliCandidates += (Join-Path (Split-Path -Parent $electron) 'resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js')
$cliPath = $cliCandidates[0]

if (-not $SkipProcessCheck) {
    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeepSeek Harness*' })
    if ($running.Count -gt 0) {
        throw 'DeepSeek Harness is running. Quit it completely (including the tray icon), then run this script again.'
    }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$profileBackup = $profilePkg + '.bak-' + $stamp
Copy-Item -LiteralPath $profilePkg -Destination $profileBackup -Force

$installRoot = Join-Path $DshHome 'local-bundles\dsh-desktop-compat-suite'
$installParent = Split-Path -Parent $installRoot
if (-not (Test-Path -LiteralPath $installParent)) { New-Item -ItemType Directory -Path $installParent -Force | Out-Null }
if (Test-Path -LiteralPath $installRoot) {
    $oldCopy = $installRoot + '.old-' + $stamp
    Move-Item -LiteralPath $installRoot -Destination $oldCopy
    Write-Host "Previous bundle copy moved to $oldCopy"
}
New-Item -ItemType Directory -Path $installRoot -Force | Out-Null
$installPaths = @()
foreach ($bundle in $bundleSpecs) {
    $target = Join-Path $installRoot (Split-Path $bundle.Source -Leaf)
    Copy-Item -LiteralPath $bundle.Source -Destination $target -Recurse -Force
    $installPaths += $target
}

Write-Host 'Registering the seven bundles through the bundled DSH Desktop CLI...'
$oldRace = $env:ELECTRON_RUN_AS_NODE
$oldHome = $env:DSH_HOME
$code = 1
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $env:DSH_HOME = $DshHome
    Push-Location $profileDir
    try {
        & $electron $cliPath plugin --profile desktop add @installPaths | Out-Host
        $code = $LASTEXITCODE
    } finally { Pop-Location }
} finally {
    $env:ELECTRON_RUN_AS_NODE = $oldRace
    $env:DSH_HOME = $oldHome
}
if ($code -ne 0) {
    throw "DSH plugin registration failed (exit code $code). Original profile package backup: $profileBackup"
}

$pkg = Get-Content -Raw -LiteralPath $profilePkg | ConvertFrom-Json
foreach ($bundle in $bundleSpecs) {
    $dep = $pkg.dependencies.PSObject.Properties[$bundle.Name]
    if ($null -eq $dep) { throw "Profile package.json is missing dependency $($bundle.Name)." }
}
$selected = @($pkg.dsh.profile.bundles)
foreach ($bundle in $bundleSpecs) {
    if ($selected -notcontains $bundle.Name) { throw "Profile bundle list is missing $($bundle.Name)." }
}

# Remove legacy profile-level threshold/pwsh-sandbox overrides written by the old
# suite. These settings now live in independent bundle patch layers; a leftover
# profile override would replace bundle config wholesale and prevent disabling
# a bundle from restoring DSH defaults. The helper removes only the exact
# auto-generated shapes and warns about custom content.
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
if (-not (Test-Path -LiteralPath $patchPath -PathType Leaf)) { throw "Profile patch was not found: $patchPath" }
$patchBackup = $patchPath + '.bak-' + $stamp
Copy-Item -LiteralPath $patchPath -Destination $patchBackup -Force
$helperPath = Join-Path $repoRoot 'scripts\migrate-profile.mjs'
if (-not (Test-Path -LiteralPath $helperPath -PathType Leaf)) { throw "Installer helper is missing: $helperPath" }
$expectedPwshPath = ''
$systemRoot = $env:SystemRoot
if ([string]::IsNullOrWhiteSpace($systemRoot)) { $systemRoot = $env:windir }
if (-not [string]::IsNullOrWhiteSpace($systemRoot)) { $expectedPwshPath = Join-Path $systemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
$oldRace = $env:ELECTRON_RUN_AS_NODE
$migrationCode = 1
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $electron $helperPath $patchPath $cliPath $expectedPwshPath | Out-Host
    $migrationCode = $LASTEXITCODE
} finally { $env:ELECTRON_RUN_AS_NODE = $oldRace }
if ($migrationCode -ne 0) { throw "Could not migrate old profile overrides (exit code $migrationCode). Patch backup: $patchBackup" }

$agentsSource = Join-Path $repoRoot 'config\AGENTS.md'
$agentsTarget = Join-Path $DshHome 'AGENTS.md'
if ($SkipAgents) {
    Write-Host 'Skipped AGENTS.md (the profile already has its own instructions).'
} else {
    if (-not (Test-Path -LiteralPath $agentsSource -PathType Leaf)) { throw "AGENTS.md source is missing: $agentsSource" }
    $agentsChanged = $true
    if (Test-Path -LiteralPath $agentsTarget -PathType Leaf) {
        $sameAgents = (Get-FileHash -LiteralPath $agentsSource -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $agentsTarget -Algorithm SHA256).Hash
        if ($sameAgents) { $agentsChanged = $false }
        else {
            $agentsBackup = $agentsTarget + '.bak-' + $stamp
            Copy-Item -LiteralPath $agentsTarget -Destination $agentsBackup -Force
            Write-Host "Existing AGENTS.md backed up to $agentsBackup"
        }
    }
    if ($agentsChanged) { Copy-Item -LiteralPath $agentsSource -Destination $agentsTarget -Force }
    if ($agentsChanged) { Write-Host "Installed AGENTS.md: $agentsTarget" } else { Write-Host "AGENTS.md is already up to date: $agentsTarget" }
}

Write-Host ''
Write-Host 'Installed:'
Write-Host '  @local/dsh-plugin-update-watch   (插件兼容性与个性化维护)'
Write-Host '  @local/dsh-review-wrap-default   (变更评审预览换行)'
Write-Host '  @local/dsh-windows-powershell-5.1-syntax-precheck   (Windows PowerShell 5.1 语法预检)'
Write-Host '  @local/dsh-ptc-compaction-threshold   (PTC 上下文阈值限制)'
Write-Host '  @local/dsh-windows-powershell-5.1-runtime   (Windows PowerShell 5.1 运行设置)'
Write-Host '  @local/dsh-compaction-recent-turns-guard   (最近轮次上下文保护)'
Write-Host '  @local/dsh-zword-control   (zword 按需启停)'
Write-Host "Bundle files: $installRoot"
Write-Host "Profile backup: $profileBackup"
Write-Host "AGENTS.md target: $agentsTarget"
Write-Host 'Open DSH Desktop and check Plugins -> Installed.'
if (-not $NoLaunch) {
    Start-Process -FilePath $electron | Out-Null
    Write-Host 'DSH Desktop was launched.'
}

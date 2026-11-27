# No Docker commands, credentials, databases or filesystem mutation are used by these guard tests.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'docker-recovery-context.ps1')
$checks = 0
function Assert-Rejected([scriptblock]$Action, [string]$Reason) {
    $rejected = $false
    try { & $Action } catch { $rejected = $true }
    if (-not $rejected) { throw ('Expected rejection: ' + $Reason) }
}
function New-FixtureManifest {
    return @{
        formatVersion = 2; project = 'delivery-odoo-customerdev'; sourceMode = 'odoo18'; remoteSourceIncluded = $false
        writersStopped = $true; containsPrivateRecoverySecrets = $true; backupId = 'docker_20261120T120000Z_abcdef12'; serverVersion = '18.6 (Debian)'
        images = @{ postgres = ('sha256:' + 'a' * 64); backend = ('sha256:' + 'b' * 64); tools = ('sha256:' + 'c' * 64) }
    }
}
Assert-RecoveryManifest (New-FixtureManifest); $checks++
$legacy = New-FixtureManifest; $legacy.formatVersion = 1; $legacy.project = 'delivery-backoffice'
Assert-RecoveryManifest $legacy; $checks++
foreach ($project in @('unrelated-project', '../delivery-odoo-customerdev', 'delivery-restore-existing', 'delivery-odoo-x;docker')) {
    $fixture = New-FixtureManifest; $fixture.project = $project
    Assert-Rejected { Assert-RecoveryManifest $fixture } 'unapproved source project'; $checks++
    Assert-Rejected { Get-RecoveryProject $PSScriptRoot $project } 'unapproved source project before any Docker call'; $checks++
}
$fixture = New-FixtureManifest; $fixture.writersStopped = $false
Assert-Rejected { Assert-RecoveryManifest $fixture } 'writers still active'; $checks++
$fixture = New-FixtureManifest; $fixture.remoteSourceIncluded = $true
Assert-Rejected { Assert-RecoveryManifest $fixture } 'remote source included'; $checks++
$fixture = New-FixtureManifest; $fixture.images.backend = 'delivery-backoffice-backend:latest'
Assert-Rejected { Assert-RecoveryManifest $fixture } 'mutable image reference'; $checks++
$fixture = New-FixtureManifest; $fixture.sourceMode = 'production'
Assert-Rejected { Assert-RecoveryManifest $fixture } 'unknown source mode'; $checks++
foreach ($name in @('../gmail_token.json', 'gmail_token.json/extra', 'unknown.json', 'database_url;other')) {
    Assert-Rejected { Assert-RecoverySecretName $name } 'unapproved private setting path'; $checks++
}
foreach ($name in @('database_url', 'gmail_settings.json', 'gmail_token.json', 'geoapify_settings.json')) { Assert-RecoverySecretName $name; $checks++ }
if ($IsWindows) {
    if ((Resolve-RecoveryHostPath '/run/desktop/mnt/host/c/Users/test/project/settings.json') -ine (Resolve-RecoveryHostPath 'C:\Users\test\project\settings.json')) { throw 'Docker Desktop bind spelling did not resolve to the exact host path.' }
    $checks++
    if ((Resolve-RecoveryHostPath '/run/desktop/mnt/host/c/Users/test/other/settings.json') -ieq (Resolve-RecoveryHostPath 'C:\Users\test\project\settings.json')) { throw 'Unrelated host bind was accepted as the expected path.' }
    $checks++
}
foreach ($name in @('docker-backup.ps1', 'docker-restore-check.ps1', 'docker-restore-api-check.ps1', 'docker-state.ps1', 'docker-recovery-context.ps1')) {
    $tokens = $null; $errors = $null
    [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $name), [ref]$tokens, [ref]$errors) | Out-Null
    if ($errors.Count) { throw ('Invalid PowerShell syntax: ' + $name) }
    $checks++
}
Write-Output ("Recovery guard checks passed: {0}; no Docker or database operations executed." -f $checks)

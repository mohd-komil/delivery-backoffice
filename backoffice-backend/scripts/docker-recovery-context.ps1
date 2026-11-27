# Recovery identity is explicit. Never infer a target from whichever Compose project is current.
function Resolve-RecoveryHostPath([string]$Path) {
    # Docker Desktop may report ordinary binds using its VM host mount spelling.
    if ($IsWindows -and $Path -cmatch '^/run/desktop/mnt/host/([a-z])/(.+)$') {
        $Path = $Matches[1] + ':\' + $Matches[2].Replace('/', '\')
    }
    return [IO.Path]::GetFullPath($Path)
}

function Get-RecoveryProject([string]$ProjectRoot, [string]$ProjectName) {
    if ($ProjectName -ceq 'delivery-backoffice') {
        return @{ composeArguments = @('--project-directory', $ProjectRoot, '--project-name', $ProjectName, '--file', (Join-Path $ProjectRoot 'compose.yaml'))
            secretDirectory = (Join-Path $ProjectRoot '.local/docker/secrets'); sourceMode = 'mock' }
    }
    if ($ProjectName -notmatch '^delivery-odoo-[a-z0-9]+(?:-[a-z0-9]+)*$' -or $ProjectName.Length -gt 60) {
        throw 'Select delivery-backoffice or a validated delivery-odoo-* project explicitly.'
    }
    . (Join-Path $PSScriptRoot 'docker-odoo-state.ps1')
    $configuration = Get-OdooConfiguration $ProjectRoot $ProjectName
    return @{ composeArguments = @('--project-directory', $ProjectRoot, '--project-name', $ProjectName, '--file', $configuration.compose)
        secretDirectory = (Join-Path $configuration.directory 'secrets'); sourceMode = 'odoo18' }
}

function Assert-RecoveryManifest($Manifest) {
    if ($Manifest.formatVersion -notin @(1, 2) -or
        ($Manifest.formatVersion -eq 1 -and $Manifest.project -cne 'delivery-backoffice') -or
        ($Manifest.formatVersion -eq 2 -and $Manifest.project -cne 'delivery-backoffice' -and
            ($Manifest.project -notmatch '^delivery-odoo-[a-z0-9]+(?:-[a-z0-9]+)*$' -or $Manifest.project.Length -gt 60)) -or
        $Manifest.writersStopped -ne $true -or $Manifest.containsPrivateRecoverySecrets -ne $true -or
        $Manifest.backupId -notmatch '^docker_[0-9]{8}T[0-9]{6}Z_[a-f0-9]{8}$' -or
        $Manifest.serverVersion -notmatch '^18\.6(?:\s|$)') {
        throw 'Expected a completed stopped-writer backup of an explicitly supported local project.'
    }
    if ($Manifest.formatVersion -eq 2) {
        if ($Manifest.sourceMode -notin @('mock', 'odoo18') -or $Manifest.remoteSourceIncluded -ne $false) {
            throw 'Recovery never includes or activates the external Odoo database.'
        }
        foreach ($name in @('postgres', 'backend', 'tools')) {
            if ($Manifest.images[$name] -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Recovery requires immutable source image IDs.' }
        }
    }
}

function Assert-RecoverySecretName([string]$Name) {
    if ($Name -notin @('admin_password', 'app_password', 'source_owner_password', 'source_reader_password',
            'database_url', 'test_database_url', 'odoo_database_url', 'source_ca',
            'gmail_settings.json', 'gmail_oauth_client.json', 'gmail_token.json', 'geoapify_settings.json', 'visit_email_settings.json')) {
        throw 'Unexpected private configuration in recovery inventory.'
    }
}

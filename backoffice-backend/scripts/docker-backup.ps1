param([switch]$WritersStopped, [string]$ProjectName = 'delivery-backoffice', [switch]$ValidateOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Set-Location -LiteralPath $projectRoot
. (Join-Path $PSScriptRoot 'docker-state.ps1')
. (Join-Path $PSScriptRoot 'docker-recovery-context.ps1')
$context = Get-RecoveryProject $projectRoot $ProjectName
$composeArguments = $context.composeArguments
function Backup-Compose([string[]]$Command) { Docker-Checked -Arguments (@('compose') + $composeArguments + $Command) }
Backup-Compose @('config','--quiet')
$dbContainer = Backup-Compose @('ps','-q','db')
if ($dbContainer -notmatch '^[a-f0-9]{12,64}$') { throw 'Expected exactly one running database in the selected project.' }
$projectLabel = & docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' $dbContainer
if ($LASTEXITCODE -ne 0 -or $projectLabel -cne $ProjectName) { throw 'Backup requires the explicitly selected project.' }
if ((Query-Database 'postgres' 'SHOW data_directory' -Container -ContainerId $dbContainer) -ne '/var/lib/postgresql/18/docker' -or
    (Query-Database 'postgres' 'SHOW port' -Container -ContainerId $dbContainer) -ne '55432') { throw 'Unexpected Docker PostgreSQL target.' }
$dbMounts = (& docker inspect --format '{{json .Mounts}}' $dbContainer) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or @($dbMounts | Where-Object { $_.Type -eq 'volume' -and $_.Name -ceq ($ProjectName + '_pg-data') -and $_.Destination -eq '/var/lib/postgresql' }).Count -ne 1 -or
    @($dbMounts | Where-Object { $_.Destination.StartsWith('/var/lib/postgresql/') }).Count) { throw 'Database container does not use the exact expected data volume.' }
$backendContainer = Backup-Compose @('ps','-a','-q','backend')
if ($backendContainer -notmatch '^[a-f0-9]{12,64}$') { throw 'Expected one backend container for volume association checks.' }
$backendInspection = (Docker-Checked -Arguments @('inspect', $backendContainer) | ConvertFrom-Json)[0]
if ($backendInspection.Config.Labels.'com.docker.compose.project' -cne $ProjectName) { throw 'Backend belongs to another project.' }
$appMounts = (& docker inspect --format '{{json .Mounts}}' $backendContainer) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or @($appMounts | Where-Object { $_.Type -eq 'volume' -and $_.Name -ceq ($ProjectName + '_app-data') -and $_.Destination -eq '/app/.local' }).Count -ne 1 -or
    @($appMounts | Where-Object { $_.Destination.StartsWith('/app/.local/') }).Count) { throw 'Backend application data differs from the exact volume being backed up.' }
$volume = $ProjectName + '_app-data'
$volumeProject = & docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' $volume
if ($LASTEXITCODE -ne 0 -or $volumeProject -cne $ProjectName) { throw 'Unexpected application data volume ownership.' }
$images = [ordered]@{
    postgres = (Docker-Checked -Arguments @('inspect','--format','{{.Image}}',$dbContainer))
    backend = $backendInspection.Image
    tools = (Docker-Checked -Arguments @('image','inspect','--format','{{.Id}}',($ProjectName + '-tools:0.1.0')))
}
foreach ($image in $images.Values) {
    if ($image -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Source image identity is invalid.' }
    $available = Docker-Checked -Arguments @('image','inspect','--format','{{.Id}}',$image)
    if ($available -cne $image) { throw 'A source image is unavailable; retain its exact image before attempting backup.' }
}
$secretSources = [ordered]@{}
foreach ($name in @('admin_password','app_password','source_owner_password','source_reader_password','database_url','test_database_url','odoo_database_url')) {
    $secretSources[$name] = Join-Path $context.secretDirectory $name
}
# Preserve optional mounted integration configuration privately; the restore never activates it.
foreach ($mount in $appMounts) {
    if ($mount.Destination.StartsWith('/run/secrets/', [StringComparison]::Ordinal)) {
        $name = $mount.Destination.Substring('/run/secrets/'.Length)
        Assert-RecoverySecretName $name
        if ($secretSources.Contains($name)) {
            if ($mount.RW -or $mount.Type -cne 'bind' -or
                -not [string]::Equals((Resolve-RecoveryHostPath $mount.Source), (Resolve-RecoveryHostPath $secretSources[$name]), [StringComparison]::OrdinalIgnoreCase)) {
                throw 'An active connection mount differs from the selected project configuration.'
            }
        } else {
            if ($mount.RW -or $mount.Type -cne 'bind') { throw 'Optional recovery settings must be ordinary read-only host mounts.' }
            $secretSources[$name] = $mount.Source
        }
    }
}
foreach ($path in $secretSources.Values) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Recovery settings must be ordinary files.' }
}
if ($ValidateOnly) {
    Write-Output ('Validated recovery target: ' + $ProjectName + '; three local databases, project-owned files and private settings. No backup or stop was performed.')
    return
}
if (-not $WritersStopped) { throw 'Stop the selected backend/importer/tests/tools writers, then pass -WritersStopped. OSRM may remain running.' }
$running = @(Backup-Compose @('ps','--status','running','--services'))
if ('db' -notin $running -or @($running | Where-Object { $_ -notin @('db','osrm') }).Count) { throw 'Only db and optional read-only OSRM may run in the selected project during backup.' }
$active = Query-Database 'postgres' "SELECT count(*) FROM pg_stat_activity WHERE datname IN ('delivery_backoffice','delivery_backoffice_test','odoo_mock') AND state <> 'idle' AND pid <> pg_backend_pid()" -Container -ContainerId $dbContainer
if ($active -ne '0') { throw 'A local database client is active; stop writers before backup.' }

function App-DataInventory {
    $script = @'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const files=[],directories=[];
function walk(relative){
  const full=path.join('/data',relative),entry=fs.lstatSync(full);
  if(entry.isSymbolicLink())throw Error('Backup refuses symbolic links');
  if(entry.isDirectory()){
    if(relative)directories.push(relative);
    for(const name of fs.readdirSync(full).sort())walk(path.posix.join(relative,name));
  }else if(entry.isFile()){
    files.push({name:relative,size:entry.size,sha256:crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')});
  }else throw Error('Backup refuses special filesystem entries');
}
walk('');process.stdout.write(JSON.stringify({directories,files}));
'@
    $value = Docker-Checked -Arguments @('run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','1000:1000','--mount',('type=volume,src='+$volume+',dst=/data,readonly'),'--entrypoint','node',$images.tools,'-e',$script)
    return ($value | ConvertFrom-Json)
}

$backupId = 'docker_' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '_' + [Guid]::NewGuid().ToString('N').Substring(0,8)
$backupRoot = Join-Path $projectRoot '.local/backups'
if (-not (Test-Path -LiteralPath $backupRoot)) { New-Item -ItemType Directory -Path $backupRoot | Out-Null }
if ((Get-Item -LiteralPath $backupRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Backup root must not be a link.' }
$backupPath = Join-Path $backupRoot $backupId
New-Item -ItemType Directory -Path $backupPath | Out-Null
$recoveryImageTags = [ordered]@{}
foreach ($kind in $images.Keys) {
    $tag = $ProjectName + '-recovery-' + $kind + ':' + $backupId
    Docker-Checked -Arguments @('image','tag',$images[$kind],$tag)
    $recoveryImageTags[$kind] = $tag
}
if ($IsWindows) {
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq $identity) { throw 'Unable to establish the private backup owner.' }
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($identity,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    }
    Set-Acl -LiteralPath $backupPath -AclObject $acl
} else { [IO.File]::SetUnixFileMode($backupPath,[IO.UnixFileMode]'UserRead,UserWrite,UserExecute') }

$before=[ordered]@{}
$structures=[ordered]@{}
$clusterBefore = Database-ClusterSnapshot -ContainerId $dbContainer
foreach ($database in @('delivery_backoffice','odoo_mock','delivery_backoffice_test')) { $before[$database]=Database-Snapshot $database -Container -ContainerId $dbContainer }
foreach ($database in @('delivery_backoffice','odoo_mock','delivery_backoffice_test')) { $structures[$database]=Database-StructureSnapshot $database -ContainerId $dbContainer }
$fileInventory=App-DataInventory
$fileInventory | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $backupPath 'app-data-inventory.json') -Encoding utf8
$tempPath='/tmp/'+$backupId
Docker-Checked -Arguments @('exec','--user','postgres',$dbContainer,'mkdir','-m','700',$tempPath)
$archives=[ordered]@{}
foreach ($entry in @(@('delivery_backoffice','application.dump'),@('odoo_mock','source.dump'),@('delivery_backoffice_test','test.dump'))) {
    Docker-Checked -Arguments @('exec','--user','postgres',$dbContainer,'pg_dump','-U','backoffice_local_admin','-d',$entry[0],'--format=custom','--file',($tempPath+'/'+$entry[1]))
    Docker-Checked -Arguments @('exec','--user','postgres',$dbContainer,'pg_restore','--list',($tempPath+'/'+$entry[1])) | Out-Null
    Docker-Checked -Arguments @('cp',($dbContainer+':'+$tempPath+'/'+$entry[1]),(Join-Path $backupPath $entry[1]))
    $archives[$entry[1]]=(Get-FileHash -LiteralPath (Join-Path $backupPath $entry[1]) -Algorithm SHA256).Hash
}
Docker-Checked -Arguments @('exec','--user','postgres',$dbContainer,'pg_dumpall','-U','backoffice_local_admin','--globals-only','--file',($tempPath+'/globals.sql'))
Docker-Checked -Arguments @('cp',($dbContainer+':'+$tempPath+'/globals.sql'),(Join-Path $backupPath 'globals.sql'))
Docker-Checked -Arguments @('run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','1000:1000','--mount',('type=volume,src='+$volume+',dst=/data,readonly'),'--mount',('type=bind,src='+$backupPath+',dst=/backup'),'--entrypoint','tar',$images.tools,'-C','/data','-cf','/backup/app-data.tar','.')
$verifyTar = @'
const fs=require('node:fs'),crypto=require('node:crypto'),cp=require('node:child_process');
const expected=JSON.parse(fs.readFileSync('/backup/app-data-inventory.json','utf8').replace(/^\uFEFF/,''));
const entries=cp.execFileSync('tar',['-tf','/backup/app-data.tar'],{encoding:'utf8'}).trimEnd().split('\n').sort();
const names=['./',...expected.directories.map(n=>'./'+n+'/'),...expected.files.map(f=>'./'+f.name)].sort();
if(JSON.stringify(entries)!==JSON.stringify(names))throw Error('Archive inventory differs from stopped application data');
for(const file of expected.files){
  const bytes=cp.execFileSync('tar',['-xOf','/backup/app-data.tar','./'+file.name],{maxBuffer:32*1024*1024});
  if(bytes.length!==file.size||crypto.createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error('Archived file bytes differ from snapshot');
}
process.stdout.write('Application data archive verified against exact names, sizes and SHA256.\n');
'@
Docker-Checked -Arguments @('run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','1000:1000','--mount',('type=bind,src='+$backupPath+',dst=/backup,readonly'),'--entrypoint','node',$images.tools,'-e',$verifyTar)
$secretTarget=Join-Path $backupPath 'secrets'
New-Item -ItemType Directory -Path $secretTarget | Out-Null
$secretInventory=@()
foreach ($name in $secretSources.Keys) {
    $sourcePath=$secretSources[$name]
    if ((Get-Item -LiteralPath $sourcePath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Secret source must not be a link.' }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $secretTarget $name)
    if ((Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath (Join-Path $secretTarget $name) -Algorithm SHA256).Hash) { throw 'Recovery secret copy changed.' }
    $secretInventory += [ordered]@{name=$name;size=(Get-Item -LiteralPath $sourcePath).Length;sha256=(Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash}
}
$configurationInventory = @()
$configurationTarget = Join-Path $backupPath 'configuration'
New-Item -ItemType Directory -Path $configurationTarget | Out-Null
$configurationSources = @($backendInspection.Config.Labels.'com.docker.compose.project.config_files'.Split(','))
if ($context.sourceMode -ceq 'odoo18') { $configurationSources += Join-Path (Split-Path -Parent $context.secretDirectory) 'manifest.json' }
$ordinal = 0
foreach ($source in $configurationSources) {
    $sourcePath = [IO.Path]::GetFullPath($source)
    $rootPrefix = $projectRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $item = Get-Item -LiteralPath $sourcePath -Force
    if (-not $sourcePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Extension -notin @('.yaml', '.yml', '.json')) { throw 'Recovery configuration must be ordinary project-owned YAML/JSON files.' }
    $name = '{0:D2}-{1}' -f $ordinal, $item.Name
    if ($name -notmatch '^[0-9]{2}-[a-zA-Z0-9_.-]+$') { throw 'Unexpected configuration filename.' }
    $ordinal++
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $configurationTarget $name)
    $hash = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash
    if ((Get-FileHash -LiteralPath (Join-Path $configurationTarget $name) -Algorithm SHA256).Hash -cne $hash) { throw 'Recovery configuration copy changed.' }
    $configurationInventory += [ordered]@{ name = $name; size = $item.Length; sha256 = $hash }
}
foreach ($database in @('delivery_backoffice','odoo_mock','delivery_backoffice_test')) {
    $after=Database-Snapshot $database -Container -ContainerId $dbContainer
    if (($before[$database] | ConvertTo-Json -Depth 20 -Compress) -cne ($after | ConvertTo-Json -Depth 20 -Compress)) { throw "Docker $database changed during backup; no usable manifest was written." }
    if (($structures[$database] | ConvertTo-Json -Depth 20 -Compress) -cne ((Database-StructureSnapshot $database -ContainerId $dbContainer) | ConvertTo-Json -Depth 20 -Compress)) { throw "Docker $database structure changed during backup." }
}
if (($fileInventory | ConvertTo-Json -Depth 20 -Compress) -cne ((App-DataInventory) | ConvertTo-Json -Depth 20 -Compress)) { throw 'Application data volume changed during backup.' }
if (($clusterBefore | ConvertTo-Json -Depth 20 -Compress) -cne ((Database-ClusterSnapshot -ContainerId $dbContainer) | ConvertTo-Json -Depth 20 -Compress)) { throw 'Role or database permissions changed during backup.' }
$archives['globals.sql']=(Get-FileHash -LiteralPath (Join-Path $backupPath 'globals.sql') -Algorithm SHA256).Hash
$archives['app-data.tar']=(Get-FileHash -LiteralPath (Join-Path $backupPath 'app-data.tar') -Algorithm SHA256).Hash
[ordered]@{formatVersion=2;backupId=$backupId;createdAt=[DateTime]::UtcNow.ToString('o');writersStopped=$true;project=$ProjectName;
    sourceMode=$context.sourceMode;remoteSourceIncluded=$false;images=$images;recoveryImageTags=$recoveryImageTags;sourceVolumes=@(($ProjectName+'_pg-data'),$volume);configurationFiles=$configurationInventory;
    runtimeEnvironment=@($backendInspection.Config.Env | Where-Object { $_ -match '^(BACKOFFICE_RUNTIME|FRONTEND_ORIGIN|CREW_FRONTEND_ORIGIN|ROUTE_PUBLICATION_ENABLED|PORT|NODE_ENV|ODOO_SOURCE_MODE|ODOO_SOURCE_INSTANCE|ODOO_SOURCE_ALLOWED_ENDPOINT|ODOO_SOURCE_USER|ODOO_SOURCE_TRANSPORT|ODOO_SOURCE_CA_FILE|GEOAPIFY_SETTINGS_FILE|VISIT_EMAIL_SETTINGS_FILE|ROAD_ROUTING_PROVIDER|OSRM_BASE_URL|ROAD_ROUTING_DATA_VERSION|ROAD_ROUTING_MAX_SNAP_METERS|ROAD_ROUTING_SETTINGS_FILE)=' });
    serverVersion=(Query-Database 'postgres' 'SHOW server_version' -Container -ContainerId $dbContainer);cluster=$clusterBefore;snapshots=$before;structures=$structures;appData=$fileInventory;archives=$archives;recoverySecrets=$secretInventory;containsPrivateRecoverySecrets=$true} |
    ConvertTo-Json -Depth 25 | Set-Content -LiteralPath (Join-Path $backupPath 'docker-backup-manifest.json') -Encoding utf8
Write-Output "Docker backup complete: $backupPath"
Write-Output 'Three local databases, globals, complete app-data and private configuration copied. Remote Odoo was not accessed. Resume only the previously running writers.'

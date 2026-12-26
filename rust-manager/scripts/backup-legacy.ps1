# Dot-sourced by retire-legacy.ps1. Only back up verified program files.
function Save-LegacyBackup($Plan) {
    $parent = Join-Path $env:LOCALAPPDATA 'Dafiyu-Backups'
    $null = [IO.Directory]::CreateDirectory($parent)
    if (!(Test-PlainPath $parent) -or (Test-Within $parent $Plan.Root)) { throw 'unsafe-backup' }
    $folder = Join-Path $parent ('legacy-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8))
    $null = New-Item -ItemType Directory -Path $folder -ErrorAction Stop
    foreach ($key in $entryKey,$appKey) {
        if ((Get-Item -LiteralPath $key).SubKeyCount) { throw 'unexpected-registration' }
        $name = if ($key -eq $entryKey) { 'uninstall.reg' } else { 'location.reg' }
        $null = & "$env:SystemRoot\System32\reg.exe" export $key.Replace('HKCU:\','HKCU\') (Join-Path $folder $name) 2>&1
        if ($LASTEXITCODE) { throw 'registry-backup' }
    }
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    foreach ($task in $scheduler.GetFolder('\').GetTasks(1)) {
        if ($task.Name -ne 'DafiyuManagerGuard') { continue }
        $actions = $task.Definition.Actions
        $scriptFile = Join-Path $dataRoot 'state\manager-guard.vbs'
        if ($actions.Count -eq 1 -and $actions.Item(1).Type -eq 0 -and
            (Test-LegacyGuard $actions.Item(1) $scriptFile $Plan.Exe)) {
            [IO.File]::WriteAllText((Join-Path $folder 'guard.xml'),$task.Xml,[Text.Encoding]::Unicode)
            [IO.File]::Copy($scriptFile,(Join-Path $folder 'manager-guard.vbs.bak'))
        }
    }
    $profile = Join-Path $dataRoot 'config\config.json'
    if ([IO.File]::Exists($profile)) {
        if (!(Test-PlainPath $profile)) { throw 'linked-profile' }
        [IO.File]::Copy($profile,(Join-Path $folder 'desktop.json'))
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $entries = @{}
    foreach ($file in $Plan.Files) {
        $entries['app/'+$file.Substring($Plan.Root.Length+1).Replace('\','/')] = $file
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($special in 'DesktopDirectory','Programs') {
        $dir = Get-ShortcutFolder $special
        if (!$dir) { continue }
        foreach ($link in Get-ChildItem -LiteralPath $dir -File -Filter "*$product.lnk") {
            if ((Test-PlainPath $link.FullName) -and $shell.CreateShortcut($link.FullName).TargetPath -in $Plan.Exe,$Plan.Uninstaller) {
                $entries[$special+'/'+$link.Name] = $link.FullName
            }
        }
    }
    $archive = Join-Path $folder 'manager.zip'
    $zip = [IO.Compression.ZipFile]::Open($archive,'Create')
    try {
        foreach ($name in $entries.Keys) {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$entries[$name],$name,[IO.Compression.CompressionLevel]::Fastest)
        }
    } finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($name in $entries.Keys) {
            $stream = $zip.GetEntry($name).Open()
            try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($hash -ne (Get-FileHash -LiteralPath $entries[$name]).Hash) { throw 'backup-mismatch' }
        }
    } finally { $zip.Dispose() }
    [IO.File]::WriteAllText((Join-Path $folder 'original-path.txt'),$Plan.Root)
    Write-Verbose "Verified $($entries.Count) entries in $archive"
}

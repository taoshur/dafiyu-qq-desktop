# Invoked only after a successful per-user Rust install. Never run registry commands.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$RustRoot, [switch]$InspectOnly, [switch]$WithBackup)
$ErrorActionPreference = 'Stop'
# A setup launched by pwsh can inherit a PSModulePath that omits Windows PowerShell.
if ($MyInvocation.InvocationName -ne '.') {
    $env:PSModulePath = Join-Path $PSHOME 'Modules'
}
$id = 'e22b07e8-41f1-544a-abab-df6850e2f618'
$appKey = "HKCU:\Software\$id"
$entryKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$id"
$product = 'Dafiyu Control Center'
$uninstaller = "Uninstall $product.exe"
$dataRoot = Join-Path $env:APPDATA 'dafiyu-desktop'

function Test-PlainPath([string]$Path) {
    $p = [IO.Path]::GetFullPath($Path)
    while ($p) {
        if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { return $false }
        $p = [IO.Path]::GetDirectoryName($p)
    }
    return $true
}

function Test-Within([string]$Path, [string]$Root) {
    $p = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    return $p -eq $Root -or $p.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Get-LegacyRegistration {
    if (!(Test-Path -LiteralPath $entryKey)) { return }
    $entry = Get-ItemProperty -LiteralPath $entryKey
    $location = (Get-ItemProperty -LiteralPath $appKey -Name InstallLocation).InstallLocation
    return [pscustomobject]@{Entry=$entry; Location=$location}
}

function Get-LegacyPlan($Reg, [string]$NewRoot) {
    $entry = $Reg.Entry
    $root = [string]$Reg.Location
    if ($root -notmatch '^[A-Za-z]:\\[^:]+' -or $root -ne [IO.Path]::GetFullPath($root) -or
        !(Test-PlainPath $root) -or !(Test-PlainPath $NewRoot) -or
        (Test-Within $NewRoot $root) -or (Test-Within $root $NewRoot) -or
        (Test-Within $dataRoot $root) -or (Test-Within $root $dataRoot)) { throw 'unsafe-location' }
    $exe = Join-Path $root "$product.exe"
    $uninst = Join-Path $root $uninstaller
    $version = $entry.DisplayVersion
    if ($version -notin '1.2.5','1.3.0' -or $entry.DisplayName -ne "$product $version" -or
        $entry.UninstallString -ne ('"' + $uninst + '" /currentuser') -or
        $entry.DisplayIcon -ne ($exe + ',0')) { throw 'unrecognized-registration' }
    foreach ($file in $exe,$uninst) {
        if (!(Test-PlainPath $file)) { throw 'linked-binary' }
        $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
        if ($info.ProductName -ne $product -or $info.FileVersion -ne $version) { throw 'version-mismatch' }
    }
    $config = Join-Path $dataRoot 'config\config.json'
    if ([IO.File]::Exists($config)) {
        $settings = [IO.File]::ReadAllText($config) | ConvertFrom-Json
        foreach ($p in $settings.repoRoot,$settings.snowlumaRoot,$settings.dshExe) {
            if ($p -and (Test-Within $p $root)) { throw 'component-inside' }
        }
    }
    $allowed = @{}
    foreach ($line in [IO.File]::ReadAllLines((Join-Path $PSScriptRoot 'legacy-files.txt'))) {
        $hashes,$name = $line -split '  ',2
        $allowed[$name] = $hashes.Split(',')
    }
    $dirs = [Collections.Generic.List[string]]::new()
    $files = [Collections.Generic.List[string]]::new()
    $dirs.Add($root)
    for ($i=0; $i -lt $dirs.Count; $i++) {
        foreach ($item in Get-ChildItem -LiteralPath $dirs[$i] -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'linked-content' }
            $name = $item.FullName.Substring($root.Length + 1)
            if ($item.PSIsContainer) {
                if ($item.Name -in 'data','config','state','backups','node_modules','audio') { throw 'data-folder' }
                $dirs.Add($item.FullName)
                continue
            }
            # Leave diagnostics, update metadata and Python cache files in place.
            if ($name -in 'debug.log','resources\app-update.yml' -or $name -match '^resources\\douyin\\tools\\__pycache__\\[^\\]+\.pyc$') { continue }
            if ($item.IsReadOnly) { throw 'readonly-file' }
            if ($name -ne $uninstaller) {
                if (!$allowed.ContainsKey($name)) { throw 'extra-file' }
                $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash
                if ($hash -notin $allowed[$name]) { throw 'modified-file' }
            }
            $files.Add($item.FullName)
        }
    }
    if (!$files.Contains((Join-Path $root 'resources\app.asar')) -or
        !$files.Contains($exe) -or !$files.Contains($uninst)) { throw 'incomplete' }
    return [pscustomobject]@{Root=$root;Exe=$exe;Uninstaller=$uninst;Files=$files;Dirs=$dirs}
}

function Test-LegacyInUse($Plan) {
    foreach ($p in Get-CimInstance Win32_Process -Property Name,ExecutablePath) {
        if ($p.Name -eq "$product.exe" -or ($p.ExecutablePath -and (Test-Within $p.ExecutablePath $Plan.Root))) {
            return $true
        }
    }
    return $false
}

function Test-LegacyGuard($Action, [string]$ScriptPath, [string]$Exe) {
    if ($Action.Path.Trim('"') -ne "$env:SystemRoot\System32\wscript.exe" -or
        $Action.Arguments.Trim('"') -ne $ScriptPath -or ![IO.File]::Exists($ScriptPath)) { return $false }
    return [IO.File]::ReadAllLines($ScriptPath) -contains ('exe = "' + $Exe + '"')
}

function Remove-LegacyGuard($Plan) {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    foreach ($task in $folder.GetTasks(1)) {
        if ($task.Name -ne 'DafiyuManagerGuard') { continue }
        $actions = $task.Definition.Actions
        $scriptFile = Join-Path $dataRoot 'state\manager-guard.vbs'
        if ($actions.Count -eq 1 -and $actions.Item(1).Type -eq 0 -and
            (Test-LegacyGuard $actions.Item(1) $scriptFile $Plan.Exe)) {
            $folder.DeleteTask($task.Name,0)
        }
    }
}

function Get-ShortcutFolder($folder) {
    return [Environment]::GetFolderPath($folder)
}

function Remove-LegacyLinks($Plan) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($folder in 'DesktopDirectory','Programs') {
        $path = Get-ShortcutFolder $folder
        if (!$path) { continue }
        foreach ($target in $Plan.Exe,$Plan.Uninstaller) {
            $name = if ($target -eq $Plan.Exe) { $product } else { ([char]0x5378).ToString()+[char]0x8F7D+" $product" }
            $link = Join-Path $path "$name.lnk"
            if ([IO.File]::Exists($link) -and $shell.CreateShortcut($link).TargetPath -eq $target) {
                [IO.File]::Delete($link)
            }
        }
    }
}

function Remove-LegacyPayload($Plan) {
    # Stage only individually verified files on the same volume. If a lock prevents
    # any rename, put them back before touching registration or shortcuts.
    $stash = Join-Path $Plan.Root ('.dafiyu-retire-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $stash -ErrorAction Stop
    $moved = [Collections.Generic.List[string]]::new()
    try {
        foreach ($file in (@($Plan.Exe) + @($Plan.Files | Where-Object { $_ -ne $Plan.Exe }))) {
            if (!(Test-PlainPath $file) -or !(Test-Within $file $Plan.Root)) { throw 'changed-path' }
            [IO.File]::Move($file,(Join-Path $stash ([string]$moved.Count)))
            $moved.Add($file)
        }
    } catch {
        for ($i=$moved.Count-1; $i -ge 0; $i--) {
            [IO.File]::Move((Join-Path $stash ([string]$i)), $moved[$i])
        }
        [IO.Directory]::Delete($stash)
        throw
    }
    for ($i=0; $i -lt $moved.Count; $i++) {
        [IO.File]::Delete((Join-Path $stash ([string]$i)))
    }
    [IO.Directory]::Delete($stash)
    for ($i=$Plan.Dirs.Count-1; $i -ge 0; $i--) {
        $dir=$Plan.Dirs[$i]
        if ((Test-PlainPath $dir) -and ![IO.Directory]::GetFileSystemEntries($dir).Length) {
            [IO.Directory]::Delete($dir)
        }
    }
}

function Remove-LegacyRegistration($reg, $plan) {
    $current=Get-LegacyRegistration
    if (!$current -or $current.Location -ne $plan.Root -or
        $current.Entry.UninstallString -ne $reg.Entry.UninstallString) { throw 'registration-changed' }
    # Refuse to delete keys with subkeys, including any unrelated nested registration.
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($entryKey.Substring(6),$false)
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($appKey.Substring(6),$false)
}

function Get-RustInstallRoot {
    return (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DafiyuRust' -Name InstallLocation).InstallLocation
}

function Invoke-LegacyRetirement {
    $reg = Get-LegacyRegistration
    if (!$reg) { return 0 }
    try { $plan = Get-LegacyPlan $reg $RustRoot }
    catch { Write-Verbose $_.Exception.Message; return 10 }
    if (Test-LegacyInUse $plan) { return 11 }
    if ($InspectOnly) { Write-Verbose 'Recognized idle legacy installation'; return 0 }
    $registeredRust = Get-RustInstallRoot
    if ($registeredRust -ne $RustRoot) { return 12 }
    foreach ($name in 'dafiyu-rs.exe','Uninstall.exe','resources\compat\worker.cjs','resources\SnowLuma\node.exe') {
        if (!(Test-Path -LiteralPath (Join-Path $RustRoot $name) -PathType Leaf)) { return 12 }
    }
    # Back up only the desktop settings. Live databases must remain in place.
    $profilePath=Join-Path $dataRoot 'config\config.json'
    if ([IO.File]::Exists($profilePath)) {
        if (!(Test-PlainPath $profilePath)) {return 10}
        $backup=Join-Path $dataRoot 'config\pre-rust-v4.bak'
        if (![IO.File]::Exists($backup)) {
            [IO.File]::Copy($profilePath,$backup,$false)
            if ((Get-FileHash -LiteralPath $profilePath).Hash -ne (Get-FileHash -LiteralPath $backup).Hash) {return 12}
        } elseif (!(Test-PlainPath $backup)) {return 10}
    }
    if ($WithBackup) {
        . "$PSScriptRoot\backup-legacy.ps1"
        Save-LegacyBackup $plan
        # Recheck the source after the potentially long archive and hash pass.
        $again = Get-LegacyRegistration
        if (!$again -or $again.Location -ne $plan.Root -or (Get-RustInstallRoot) -ne $RustRoot) { return 12 }
        $fresh = Get-LegacyPlan $again $RustRoot
        if (Compare-Object $plan.Files $fresh.Files) { return 10 }
        if (Test-LegacyInUse $fresh) { return 11 }
        $plan = $fresh
    }
    Remove-LegacyPayload $plan
    Remove-LegacyRegistration $reg $plan
    try { Remove-LegacyLinks $plan } finally { Remove-LegacyGuard $plan }
    return 1
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        $code = Invoke-LegacyRetirement
        # powershell.exe itself can return 1 if the script failed to launch.
        if ($code -eq 1 -and $WithBackup) { exit 20 }
        exit $code
    }
    catch { Write-Verbose $_.Exception.Message; exit 12 }
}

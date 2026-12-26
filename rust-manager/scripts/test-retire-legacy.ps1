param([Parameter(Mandatory)][string]$LegacySource)
$ErrorActionPreference='Stop'
$fixture=Join-Path $PSScriptRoot ('..\target\retire-test-'+[guid]::NewGuid().ToString('N'))
$fixture=[IO.Path]::GetFullPath($fixture)
$old=Join-Path $fixture 'old app'
$new=Join-Path $fixture 'new app'
. "$PSScriptRoot\retire-legacy.ps1" -RustRoot $new
$dataRoot=Join-Path $fixture 'data'
$source=(Resolve-Path -LiteralPath $LegacySource).Path
$manager=Join-Path $old "$product.exe"
$archive=Join-Path $old 'resources\app.asar'
$uninstall=Join-Path $old $uninstaller
$version=[Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $source "$product.exe")).FileVersion
$fake=[pscustomobject]@{Location=$old;Entry=[pscustomobject]@{
    DisplayName="$product $version";DisplayVersion=$version;DisplayIcon="$manager,0"
    UninstallString=('"'+$uninstall+'" /currentuser')
}}
# Never access real registration, tasks or desktop shortcuts.
$busy=$false
$script:removed=0
$script:guard=0
function Get-LegacyRegistration { if (!$script:removed) { return $fake } }
function Test-LegacyInUse($Plan) { return $busy }
function Get-RustInstallRoot { return $new }
function Get-ShortcutFolder($folder) { return (Join-Path $fixture $folder) }
function Remove-LegacyRegistration { $script:removed++ }
function Remove-LegacyGuard { $script:guard++ }
function Assert-LegacyTest($Expected,[string]$Case) {
    $actual=Invoke-LegacyRetirement
    if ($actual -ne $Expected) { throw "$Case expected $Expected, received $actual" }
    if (!$script:removed -and (!(Test-Path -LiteralPath $manager) -or !(Test-Path -LiteralPath $archive))) { throw "Early removal $Case" }
    Write-Output "OK $Case"
}
function New-TestLink($path,$target) {
    $shell=New-Object -ComObject WScript.Shell
    $link=$shell.CreateShortcut($path)
    $link.TargetPath=$target
    $link.Save()
}
foreach ($dir in $old,$new,"$dataRoot\config","$fixture\Programs","$fixture\DesktopDirectory") {
    $null=New-Item -ItemType Directory -Path $dir -Force
}
foreach ($line in [IO.File]::ReadAllLines("$PSScriptRoot\legacy-files.txt")) {
    $rel=($line -split '  ',2)[1]
    $original=Join-Path $source $rel
    if (![IO.File]::Exists($original)) { continue }
    $dest=[IO.Path]::GetFullPath((Join-Path $old $rel))
    if (!(Test-Within $dest $old)) { throw 'Bad fixture path' }
    $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.File]::Copy($original,$dest)
}
# win-unpacked omits the uninstaller. Supply the release's version metadata
# using the matching main executable. No fixture executable is ever run.
if (Test-Path -LiteralPath "$source\$uninstaller") { [IO.File]::Copy("$source\$uninstaller",$uninstall) }
else { [IO.File]::Copy($manager,$uninstall) }
$config=Join-Path $dataRoot 'config\config.json'
[IO.File]::WriteAllText($config,'{}')
$db=Join-Path $dataRoot 'memory.db'
[IO.File]::WriteAllText($db,'keep')
Assert-LegacyTest 12 'new app incomplete'
foreach ($name in 'dafiyu-rs.exe','Uninstall.exe','resources\compat\worker.cjs','resources\SnowLuma\node.exe') {
    $file = Join-Path $new $name
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
    [IO.File]::WriteAllText($file,'test')
}
$busy=$true
Assert-LegacyTest 11 'app running'
$busy=$false
$InspectOnly=$true
Assert-LegacyTest 0 'read only'
$InspectOnly=$false
[IO.File]::WriteAllText($config,(@{repoRoot="$old\resources\qq-bridge"}|ConvertTo-Json))
Assert-LegacyTest 10 'active component inside old app'
[IO.File]::WriteAllText($config,'{}')
[IO.File]::WriteAllText("$old\personal.db",'keep')
Assert-LegacyTest 10 'extra database'
[IO.File]::Delete("$old\personal.db")
$fake.Entry.DisplayIcon='another.exe'
Assert-LegacyTest 10 'registration mismatch'
$fake.Entry.DisplayIcon="$manager,0"
$orig=[IO.File]::ReadAllBytes($archive)
[IO.File]::AppendAllText($archive,'modified')
Assert-LegacyTest 10 'modified code'
[IO.File]::WriteAllBytes($archive,$orig)
$lock=[IO.File]::Open($archive,'Open','Read','Read')
try {
    $blocked=$false
    try { $null=Invoke-LegacyRetirement } catch { $blocked=$true }
    if (!$blocked -or $script:removed -or !(Test-Path -LiteralPath $manager)) { throw 'Rollback failed' }
    'OK file lock rollback'
} finally { $lock.Dispose() }
$vbs=Join-Path $dataRoot 'manager-guard.vbs'
[IO.File]::WriteAllText($vbs,('exe = "'+$manager+'"'))
$action=[pscustomobject]@{Path="$env:SystemRoot\System32\wscript.exe";Arguments=('"'+$vbs+'"')}
if (!(Test-LegacyGuard $action $vbs $manager) -or (Test-LegacyGuard $action $vbs "$new\dafiyu-rs.exe")) { throw 'Wrong guard match' }
$desktop="$fixture\DesktopDirectory\$product.lnk"
$other="$fixture\Programs\$product.lnk"
New-TestLink $desktop $manager
New-TestLink $other "$new\dafiyu-rs.exe"
if ((Get-Content -LiteralPath "$dataRoot\config\pre-rust-v4.bak" -Raw) -ne '{}'){throw 'Missing desktop snapshot'}
Assert-LegacyTest 1 "clean retirement $version"
if ((Test-Path -LiteralPath $desktop) -or !(Test-Path -LiteralPath $other) -or
    (Test-Path -LiteralPath $old) -or $script:guard -ne 1 -or $script:removed -ne 1 -or
    [IO.File]::ReadAllText($db) -ne 'keep' -or [IO.File]::ReadAllText($config) -ne '{}') { throw 'Wrong removal scope' }
Assert-LegacyTest 0 'repeat install without legacy'

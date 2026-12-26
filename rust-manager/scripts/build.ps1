param([switch]$SkipCompile,[switch]$Full,[switch]$Standard)
if ($Full -and $Standard) { throw "Choose one installer variant" }
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$env:Path="$HOME\.cargo\bin;"+$env:Path
function Assert-BuildExit { if ($LASTEXITCODE -ne 0) {throw "Build exited $LASTEXITCODE"} }
if (!$SkipCompile) {
  cargo build --release --locked --manifest-path core/Cargo.toml -j 6
  Assert-BuildExit
  npm.cmd ci --prefix core --ignore-scripts --no-audit --no-fund --prefer-offline
  Assert-BuildExit
  node scripts/prepare.cjs
  Assert-BuildExit
  if ($Full -or $Standard) {
    . "$PSScriptRoot/full-input.ps1"
    if ($Standard) { node scripts/full.cjs --standard } else { node scripts/full.cjs }
    Assert-BuildExit
  }
  cargo build --locked --release -j 8
  Assert-BuildExit
}
Copy-Item -LiteralPath core/target/release/dafiyu-host.exe -Destination stage/resources/dafiyu-host.exe -Force
Copy-Item -LiteralPath core/target/release/dafiyu-chat.exe -Destination stage/resources/dafiyu-chat.exe -Force
Copy-Item -LiteralPath target/release/dafiyu-rs.exe -Destination stage/dafiyu-rs.exe -Force
$nsis=Get-Command makensis.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
if (!$nsis) {
  $nsis=Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache\nsis-*\*\makensis.exe" -File | Select-Object -First 1 -ExpandProperty FullName
}
if (!$nsis) { throw 'NSIS 3 (Unicode) required' }
$base=(Resolve-Path stage).Path
$lines=Get-ChildItem -LiteralPath 'stage\resources' -Recurse -File | ForEach-Object {
  $relative=$_.FullName.Substring($base.Length+1).Replace('$','$$')
  'Delete "$INSTDIR\'+$relative+'"'
}
$lines+=Get-ChildItem -LiteralPath 'stage\resources' -Recurse -Directory | Sort-Object -Property { $_.FullName.Length } -Descending | ForEach-Object {
  'RMDir "$INSTDIR\'+$_.FullName.Substring($base.Length+1).Replace('$','$$')+'"'
}
$lines+='RMDir "$INSTDIR\resources"'
Set-Content -LiteralPath remove.tmp -Value $lines -Encoding utf8BOM
New-Item -ItemType Directory -Force dist | Out-Null
if ($Full.IsPresent -ne (Test-Path 'stage/resources/offline/WebView2-x64.exe')) { throw 'Build variant mismatch' }
if ($Standard.IsPresent -ne (Test-Path 'stage/resources/offline/dsh-setup.cjs')) { throw 'Standard variant mismatch' }
$flags=@('/INPUTCHARSET','UTF8','/V2')
if ($Full) { $flags+='/DFULL' }
if ($Standard) { $flags+='/DSTANDARD' }
& $nsis @flags 'installer.nsi'
Assert-BuildExit
Get-FileHash dist/Dafiyu-Rust-Setup.exe -Algorithm SHA256 | ForEach-Object { $_.Hash+'  Dafiyu-Rust-Setup.exe' } | Set-Content dist/SHA256SUMS.txt -Encoding ascii
Get-Item stage/dafiyu-rs.exe,dist/Dafiyu-Rust-Setup.exe | Select-Object FullName,Length

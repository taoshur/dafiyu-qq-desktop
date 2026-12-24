param([string]$PreviousInstaller)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$root=(Get-Location).Path
$target=Join-Path $root ('target\install-test-'+[guid]::NewGuid().ToString('N'))
$exe=Join-Path $target 'dafiyu-rs.exe'
$installer=(Resolve-Path 'dist\Dafiyu-Rust-Setup.exe').Path
if ((Get-FileHash $installer).Hash -ne (Get-Content dist/SHA256SUMS.txt).Split(' ')[0]) {throw 'Checksum mismatch'}
$report=Join-Path $root 'dist\verification'
New-Item -ItemType Directory -Path $report -Force | Out-Null
function Invoke-TestProcess([string]$File,[string]$Parameters,[int]$Seconds) {
  $p=Start-Process -FilePath $File -ArgumentList $Parameters -WindowStyle Hidden -PassThru
  if (!$p.WaitForExit(1000*$Seconds)) {throw "Timeout $File"}
  if ($p.ExitCode -ne 0) {throw "Exit $($p.ExitCode) from $File"}
  return $p.Id
}
if ($PreviousInstaller) {
  $prev=(Resolve-Path -LiteralPath $PreviousInstaller).Path
  if ((Get-FileHash $prev).Hash -ne '0BE1C83FF6A0E01FFEB4DA4DBD0FD0562DF71FB7FDD50BBBED1B0E219AA3169B') {throw 'Invalid baseline'}
  $null=Invoke-TestProcess $prev "/S /ISOLATED /D=$target" 180
  if (!(Test-Path "$target\isolated.install") -or (Test-Path "$target\resources\offline")) {throw 'Baseline failed'}
  Set-Content "$target\user-owned-test.txt" 'Keep me'
  "Installed 2.1 standard baseline"
}
$null=Invoke-TestProcess $installer "/S /ISOLATED /D=$target" 270
if (!(Test-Path -LiteralPath "$target\isolated.install")) {throw 'Isolated installation failed'}
if (!(Test-Path -LiteralPath "$target\Uninstall.exe")) {throw 'No uninstaller'}
if ($PreviousInstaller -and (Get-Content "$target\user-owned-test.txt") -ne 'Keep me') {throw 'Lost baseline data'}
Set-Content "$target\user-owned-test.txt" 'Keep me'
"First full install passed"
$null=Invoke-TestProcess $installer "/S /ISOLATED /D=$target" 270
if ((Get-Content "$target\user-owned-test.txt") -ne 'Keep me') { throw 'Upgrade touched unowned files' }
$base=(Resolve-Path stage).Path
$files=Get-ChildItem $base -Recurse -File
foreach ($file in $files) {
  $dest=Join-Path $target $file.FullName.Substring($base.Length+1)
  if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $dest).Hash){ throw "Mismatch $dest" }
}
"Verified $($files.Count) installed files"
if (Test-Path "$target\resources\python\python.exe") {
  & "$target\resources\SnowLuma\node.exe" scripts/test-full.cjs "$target\resources"
  if ($LASTEXITCODE) { throw 'Offline test failed' }
}
$qa=Invoke-TestProcess $exe '--self-test' 120
$fixture=Get-ChildItem $env:TEMP -Directory -Filter "df-rust-qa-$qa-*" | Sort-Object CreationTime -Descending | Select-Object -First 1
$data=Get-Content -LiteralPath "$($fixture.FullName)\report.json" -Raw | ConvertFrom-Json
if (!$data.ok -or $data.channels -ne 101 -or !$data.service.stop -or $data.taskErrors.Count -gt 0) {throw 'Service or data tests failed'}
$data.PSObject.Properties.Remove('fixture')
$data | ConvertTo-Json -Depth 10 | Set-Content "$report\backend.json"
$bench=python scripts/bench.py $exe
if ($LASTEXITCODE -ne 0) { throw 'WebView2 benchmark failed' }
$stats=$bench|ConvertFrom-Json
if ($stats.pages -ne 16 -or !(Test-Path -LiteralPath "$($stats.folder)\embed-ok.log")) {throw 'Embedded view authentication failed'}
$wiz=(Get-Content -LiteralPath "$($stats.folder)\rendered.json" -Raw | ConvertFrom-Json).detail.migration
if (!$wiz){throw 'Wizard smoke test missing'}
$wiz
Copy-Item -LiteralPath "$($stats.folder)\rendered.json" -Destination "$report\pages.json"
$stats.PSObject.Properties.Remove('folder')
$stats | ConvertTo-Json -Depth 10 | Set-Content "$report\rust.json"
$stats|ConvertTo-Json -Depth 10
$null=Invoke-TestProcess "$target\Uninstall.exe" "/S _?=$target" 90
if ((Test-Path $exe) -or (Test-Path "$target\resources") -or !(Test-Path "$target\user-owned-test.txt")) {throw 'Uninstall did not preserve ownership boundary'}
foreach($name in 'user-owned-test.txt','Uninstall.exe'){
  $file=Join-Path $target $name
  if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file -Force}
}
if(!(Get-ChildItem -LiteralPath $target -Force)){[IO.Directory]::Delete($target)}
"Isolated install/upgrade files, functional tests, UI and uninstall passed. Files verified: $($files.Count)" | Set-Content "$report\installer.txt"
Get-Content "$report\installer.txt"
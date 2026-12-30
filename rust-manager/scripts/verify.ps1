param([string]$PreviousInstaller, [string]$InstallerDirectory='dist', [string]$StageDirectory='stage')
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$root=(Get-Location).Path
$target=Join-Path $root ('target\install-test-'+[guid]::NewGuid().ToString('N'))
$exe=Join-Path $target 'dafiyu-rs.exe'
$installer=(Resolve-Path -LiteralPath (Join-Path $InstallerDirectory 'Dafiyu-Rust-Setup.exe')).Path
if ((Get-FileHash $installer).Hash -ne (Get-Content -LiteralPath (Join-Path $InstallerDirectory 'SHA256SUMS.txt')).Split(' ')[0]) {throw 'Checksum mismatch'}
$report=Join-Path $InstallerDirectory 'verification'
New-Item -ItemType Directory -Path $report -Force | Out-Null
function Invoke-TestProcess([string]$File,[string]$Parameters,[int]$Seconds) {
  $p=Start-Process -FilePath $File -ArgumentList $Parameters -WindowStyle Hidden -PassThru
  if (!$p.WaitForExit(1000*$Seconds)) {throw "Timeout $File"}
  if ($p.ExitCode -ne 0) {throw "Exit $($p.ExitCode) from $File"}
  return $p.Id
}
if ($PreviousInstaller) {
  $prev=(Resolve-Path -LiteralPath $PreviousInstaller).Path
  $baseline=switch ((Get-FileHash -LiteralPath $prev).Hash) {
    'CBC2E71930EB0C2AA63FE37DC25BCD9A240FCA1E2C1FDCE2E40D513C846583DA' { '4.13.0-r2-standard' }
    '1C7CECB574C304182931D5CE783059C532A7E2B992C4E978C005385636B87C92' { '4.13.0-standard' } # GitHub v4.13.0
    'C62908EAB1F3E14229879E5784BDDE8DB906AC639D81B9EE01EBFA1A9FE5C2FF' { '4.9.0-standard' }
    'BE9BDBFD267509BADEA99D214EBBC3FECC2EB4248A295B854FAE19884FBCC266' { '2.1.0-standard' } # GitHub v2.1.0
    '0BE1C83FF6A0E01FFEB4DA4DBD0FD0562DF71FB7FDD50BBBED1B0E219AA3169B' { '2.1' }
    '6784C0FA5DBB3EA76822800F6BCA4D1AB9DF9981FBF907B46CD6546E09D5F8FE' { '2.3' }
    '5DDAA5F1E3F43DB394209218F9D2B3CF2E76249B055FCBE5EC621AF4103ADD21' { '2.6' }
    'AF1E0F905B993041F697E35233DE4CF4FB3553A815C4710E1C920950312CCDCA' { '3.0' }
    'A619C10B6CC73544C9B41511053C027D2C7FAE0D0631962F3696BCC2F4FB406A' { '4.0' }
    '01CD0EAF6FBDD9DCBF0E5ECB2C0C216D9112FEE954C133DA08617CCC97DB752C' { '4.6.0-standard' } # GitHub v4.6.0
    '75CE8BEB4D4EC343DEDF733232DF3CA774D4DACE034BDC20A27C4CD6F799DE35' { '4.8.0-standard' } # GitHub v4.8.0
    default { throw 'Invalid baseline' }
  }
  $null=Invoke-TestProcess $prev "/S /ISOLATED /D=$target" 180
  if (!(Test-Path "$target\isolated.install") -or (($baseline -eq "2.1") -eq (Test-Path "$target\resources\offline"))) {throw 'Baseline failed'}
  if ($baseline -in @('2.1.0-standard','4.6.0-standard','4.8.0-standard','4.9.0-standard','4.13.0-standard','4.13.0-r2-standard') -and !(Test-Path "$target\resources\offline\dsh-setup.cjs")) {throw 'Missing standard bootstrapper'}
  Set-Content "$target\user-owned-test.txt" 'Keep me'
  "Installed $baseline baseline"
}
$null=Invoke-TestProcess $installer "/S /ISOLATED /D=$target" 270
if (!(Test-Path -LiteralPath "$target\isolated.install")) {throw 'Isolated installation failed'}
if (!(Test-Path -LiteralPath "$target\Uninstall.exe")) {throw 'No uninstaller'}
if ($PreviousInstaller -and (Get-Content "$target\user-owned-test.txt") -ne 'Keep me') {throw 'Lost baseline data'}
Set-Content "$target\user-owned-test.txt" 'Keep me'
if (Test-Path -LiteralPath "$target\resources\qq-bridge\node_modules\@snowluma\mcp\package.json"){throw "Retired test dependency still present"}
if ($PreviousInstaller -and $baseline -eq '4.13.0-r2-standard') {
  foreach ($name in '小鲸鱼.md','傲娇助手.md') {
    if (Test-Path -LiteralPath "$target\resources\qq-bridge\roles\$name") {throw "Retired template still present: $name"}
  }
}
if ($PreviousInstaller -and $baseline -eq '2.1.0-standard') {
  & "$target\resources\SnowLuma\node.exe" -e "const {retired}=require('./scripts/retire-bridge-files.cjs');for(const name of Object.keys(retired))if(require('node:fs').existsSync(require('node:path').join(process.argv[1],name)))throw Error(name)" "$target\resources\qq-bridge"
  if ($LASTEXITCODE) { throw 'Retired bridge files still present' }
}
"First full install passed"
$null=Invoke-TestProcess $installer "/S /ISOLATED /D=$target" 270
if ((Get-Content "$target\user-owned-test.txt") -ne 'Keep me') { throw 'Upgrade touched unowned files' }
$base=(Resolve-Path -LiteralPath $StageDirectory).Path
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
function Remove-CompletedFixture([string]$Folder,[string]$Evidence){
  $item=Get-Item -LiteralPath $Folder
  $tmp=(Resolve-Path -LiteralPath $env:TEMP).ProviderPath
  if ($item.Name -notmatch '^df-rust-qa-\d+-\d+$' -or !$item.PSIsContainer -or
      $item.Parent.FullName -ne $tmp -or $item.LinkType -or $item.Parent.LinkType -or
      (Resolve-Path -LiteralPath $Folder).ProviderPath -ne $item.FullName -or
      !(Test-Path -LiteralPath (Join-Path $item.FullName $Evidence) -PathType Leaf) -or
      !(Test-Path -LiteralPath (Join-Path $item.FullName 'test-bridge') -PathType Container)) {
      throw 'Invalid QA fixture'
  }
  # Keep incomplete or locked fixtures for diagnosis. Never sweep other runs.
  Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Continue
}
$fixture=Get-ChildItem $env:TEMP -Directory -Filter "df-rust-qa-$qa-*" | Sort-Object CreationTime -Descending | Select-Object -First 1
$data=Get-Content -LiteralPath "$($fixture.FullName)\report.json" -Raw | ConvertFrom-Json
if (!$data.ok -or $data.channels -ne @(Get-Content -LiteralPath (Join-Path $root 'channels.tmp')).Count -or !$data.service.stop -or !$data.service.unifiedOwned -or !$data.service.hostOwned -or $data.taskErrors.Count -gt 0) {throw 'Service or data tests failed'}
$data.PSObject.Properties.Remove('fixture')
$data | ConvertTo-Json -Depth 10 | Set-Content "$report\backend.json"
Remove-CompletedFixture $fixture.FullName 'report.json'
$bench=python scripts/bench.py $exe
if ($LASTEXITCODE -ne 0) { throw 'WebView2 benchmark failed' }
$stats=$bench|ConvertFrom-Json
if ($stats.pages -ne 29 -or !(Test-Path -LiteralPath "$($stats.folder)\embed-ok.log")) {throw 'Embedded view authentication failed'}
$detail=(Get-Content -LiteralPath "$($stats.folder)\rendered.json" -Raw -Encoding utf8 | ConvertFrom-Json).detail
$expected='services performance storage startup env diary memory logs bilibili config chat agent friends tools backups setup singing overview environment douyin about login persona slang behavior sessions access usage embed' -split ' '
if (Compare-Object $expected @($detail.pages | ForEach-Object page)) {throw 'Missing or duplicate tested pages'}
$wiz=$detail.migration
if (!$wiz){throw 'Wizard smoke test missing'}
$wiz
Copy-Item -LiteralPath "$($stats.folder)\rendered.json" -Destination "$report\pages.json"
Remove-CompletedFixture $stats.folder 'rendered.json'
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

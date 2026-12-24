$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$installer=(Resolve-Path 'dist/Dafiyu-Rust-Setup.exe').Path
$target=Join-Path (Resolve-Path target).Path ('全新 安装 '+[guid]::NewGuid().ToString('N'))
function Invoke-IsolatedProgram([string]$program,[string]$parameters) {
  $proc=Start-Process -FilePath $program -ArgumentList $parameters -WindowStyle Hidden -PassThru
  if (!$proc.WaitForExit(240000) -or $proc.ExitCode -ne 0) { throw "Isolated run failed $program" }
}
Invoke-IsolatedProgram $installer "/S /ISOLATED /D=$target"
if (!(Test-Path -LiteralPath "$target\isolated.install")) {throw 'Missing isolation marker'}
$prefix=(Resolve-Path stage).Path
$items=Get-ChildItem -LiteralPath $prefix -Recurse -File
foreach($item in $items){
  $p=Join-Path $target $item.FullName.Substring($prefix.Length+1)
  if ((Get-FileHash -LiteralPath $item.FullName).Hash -ne (Get-FileHash -LiteralPath $p).Hash){throw "Mismatch $p"}
}
"Verified $($items.Count) files on fresh install"
& "$target\resources\SnowLuma\node.exe" scripts/test-full.cjs "$target\resources"
if ($LASTEXITCODE) {throw 'Component installation failed'}
& "$target\resources\SnowLuma\node.exe" scripts/test-migration.cjs "$target\resources"
if($LASTEXITCODE){throw 'Migration test failed'}
if((Get-ChildItem -Path "$target\resources\singing" -File -Recurse).Count -ne 17){throw 'Singing files missing'}
if (Test-Path "$target\resources\offline\dsh-setup.cjs"){
  foreach($name in 'DeepSeekHarness-Setup.exe','WebView2-x64.exe') {
    if(Test-Path "$target\resources\offline\$name"){throw "Unexpected payload $name"}
  }
  $signature=Get-AuthenticodeSignature -LiteralPath "$target\resources\offline\MicrosoftEdgeWebview2Setup.exe"
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*'){throw 'Invalid Microsoft signature'}
  & "$target\resources\SnowLuma\node.exe" scripts/test-standard.cjs "$target\resources"
  if ($LASTEXITCODE) {throw "Standard checks failed"}
  "Verified Microsoft bootstrapper signature and absence of standalone installers"
} else {
foreach ($file in 'WebView2-x64.exe','DeepSeekHarness-Setup.exe'){
 if ((Get-AuthenticodeSignature -LiteralPath "$target\resources\offline\$file").Status -ne 'Valid') {throw "Invalid signature $file"}
}
"Both offline setup signatures verified"
}
Invoke-IsolatedProgram "$target\Uninstall.exe" "/S _?=$target"
if ((Test-Path "$target\resources") -or (Test-Path "$target\dafiyu-rs.exe")) {throw 'Residual installation detected'}
if (Test-Path -LiteralPath "$target\Uninstall.exe"){Remove-Item -LiteralPath "$target\Uninstall.exe" -Force}
if(Test-Path -LiteralPath $target){[IO.Directory]::Delete($target)}
"Clean install and uninstall passed in a Chinese path with spaces"

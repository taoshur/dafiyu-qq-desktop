param([ValidatePattern('^py-[a-f0-9]{32}$')][string]$TemporaryName=('py-'+[guid]::NewGuid().ToString('N')))
$inputs = 'target/full-input'
$expected = @{
  'runtime.zip'='76F238F606250C87C6BEAC75DCCD35EE99070A13490555936ABB6CB64ECCE3D0'
  'DeepSeekHarness-Setup.exe'='013E28BC8C714749331308386D814108336851914D243AA6BCFD14DE1AB30923'
  'WebView2-x64.exe'='3676000D661EF2532B384D985C4E508862F3F7C0426A9E7C66895C28D9F0C8AC'
}
if ($Standard) {
  $expected.Remove('DeepSeekHarness-Setup.exe')
  $expected.Remove('WebView2-x64.exe')
  $expected['MicrosoftEdgeWebview2Setup.exe']='63E5BF691A7EF836950A28AB98DCA63A0572BDADABE15A69588E61CF7F1812A1'
}
foreach ($name in $expected.Keys) {
  $file=Join-Path $inputs $name
  if ((Get-FileHash $file).Hash -ne $expected[$name]) { throw "Unexpected input $file" }
  if ($name.EndsWith('.exe') -and (Get-AuthenticodeSignature $file).Status -ne 'Valid') { throw "Invalid signature $file" }
}
$python=Join-Path $inputs $TemporaryName
Expand-Archive "$inputs/runtime.zip" -DestinationPath $python
'python313.zip','.','Lib/site-packages','..\douyin\tools','..\douyin\lib','import site' | Set-Content "$python/python313._pth" -Encoding ascii
'import sys','sys.dont_write_bytecode = True' | Set-Content "$python/sitecustomize.py" -Encoding ascii
& "$python/python.exe" -B -c 'import py_compile,sys,pathlib;p=pathlib.Path(sys.executable).parent;py_compile.compile(str(p/"sitecustomize.py"),cfile=str(p/"sitecustomize.pyc"),dfile="sitecustomize.py",doraise=True)'
if ($LASTEXITCODE) { throw 'Cannot compile Python startup module' }
Remove-Item -LiteralPath "$python/sitecustomize.py"
$site=New-Item -ItemType Directory -Path "$python/Lib/site-packages"
'import sys; sys.dont_write_bytecode = True' | Set-Content (Join-Path $site.FullName "00-dafiyu.pth") -Encoding ascii
Get-ChildItem "$inputs/social" -Exclude 'bin','__pycache__' | Copy-Item -Destination $site.FullName -Recurse
& "$python/python.exe" -B -c 'import ssl,curl_cffi,httpx,sys,bilibili_api,mcp,qrcode,aiohttp;assert sys.dont_write_bytecode;print(sys.version,curl_cffi.__version__,httpx.__version__)'
if ($LASTEXITCODE) { throw 'Python test failed' }
$env:DF_PY_HOME=(Resolve-Path $python).Path

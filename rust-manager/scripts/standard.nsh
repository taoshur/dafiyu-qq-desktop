  SetOutPath "$INSTDIR"
  StrCmp $QA 1 stdReady
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" +2
  StrCmp $0 "0.0.0.0" 0 stdDsh
  ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" +2
  StrCmp $0 "0.0.0.0" 0 stdDsh
  MessageBox MB_YESNO|MB_ICONQUESTION "管理器需要 Microsoft Edge WebView2 才能打开。现在从微软联网安装吗？$\r$\n稍后也可运行安装目录下的 resources\offline\MicrosoftEdgeWebview2Setup.exe。" /SD IDNO IDNO stdDsh
  DetailPrint "正在从微软安装 WebView2，请保持联网…"
  ClearErrors
  ExecWait '"$INSTDIR\resources\offline\MicrosoftEdgeWebview2Setup.exe" /silent /install' $0
  IfErrors stdWebFailed
  StrCmp $0 0 stdDsh
stdWebFailed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "WebView2 安装未完成。请在打开管理器前运行安装目录下的 resources\offline\MicrosoftEdgeWebview2Setup.exe。" /SD IDOK
stdDsh:
!ifndef HARNESS
  DetailPrint "正在检测 DeepSeek Harness…"
  nsExec::ExecToLog '"$INSTDIR\resources\SnowLuma\node.exe" "$INSTDIR\resources\offline\dsh-setup.cjs" detect'
  Pop $0
  StrCmp $0 0 stdReady
  MessageBox MB_YESNO|MB_ICONQUESTION "未检测到 DeepSeek Harness。要从 DeepSeek 官网下载并打开 Windows 安装向导吗？下载量约 300 MB。$\r$\n已有自定义安装或暂不使用时可选择“否”。" /SD IDNO IDNO stdReady
  InitPluginsDir
  DetailPrint "正在下载 DeepSeek Harness，完成后将核验数字签名…"
  SetDetailsView show
  nsExec::ExecToLog '"$INSTDIR\resources\SnowLuma\node.exe" --use-system-ca "$INSTDIR\resources\offline\dsh-setup.cjs" download "$PLUGINSDIR\DeepSeekHarness-Setup.exe"'
  Pop $0
  StrCmp $0 0 0 stdDshFailed
  ClearErrors
  ExecWait '"$PLUGINSDIR\DeepSeekHarness-Setup.exe"' $0
  IfErrors stdDshFailed
  StrCmp $0 0 stdReady
stdDshFailed:
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "DeepSeek Harness 下载、签名验证或安装未完成。是否打开官网下载页？" /SD IDNO IDNO stdReady
  ExecShell "open" "https://deepseek.com/harness/"
!endif
stdReady:

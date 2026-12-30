Unicode true
!define DAFIYU_VERSION "4.15.0"
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include x64.nsh
RequestExecutionLevel user
AllowSkipFiles off
!ifdef FULL
SetCompressor zlib
Name "大肥鱼管理器 ${DAFIYU_VERSION} · Rust 完整版"
!else ifdef STANDARD
; Per-file compression keeps extraction seekable and limits dictionary memory.
SetCompressor lzma
SetCompressorDictSize 16
Name "大肥鱼管理器 ${DAFIYU_VERSION} · Rust 标准完整版"
!else
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Name "大肥鱼管理器 ${DAFIYU_VERSION} · Rust"
!endif
!ifndef OUTPUT_FILE
!define OUTPUT_FILE "dist\Dafiyu-Rust-Setup.exe"
!endif
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Dafiyu Rust"
Icon "icon.ico"
UninstallIcon "icon.ico"
VIProductVersion "${DAFIYU_VERSION}.0"
VIAddVersionKey "ProductName" "Dafiyu Rust"
VIAddVersionKey "FileDescription" "大肥鱼管理器 · Rust"
VIAddVersionKey "FileVersion" "${DAFIYU_VERSION}"
VIAddVersionKey "LegalCopyright" "Dafiyu"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DafiyuRust"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
Var LegacyNote
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_TEXT "$LegacyNote请从桌面打开大肥鱼管理器。首次启动会自动迁移符合条件的 1.x 配置与数据，保留原项目。若跳过 WebView2，请在首次启动前完成安装。"
!ifdef FULL
!define MUI_WELCOMEPAGE_TEXT "本程序为当前用户安装 Windows x64 完整版，保留已有配置。$\r$\n$\r$\n重新安装前请先停止使用内置 Node 的桥接服务，再从托盘退出 Rust 管理器。$\r$\n$\r$\n系统缺少 WebView2 时将调用内置安装程序。首次部署请在管理器中确认许可并安装 SnowLuma 和 QQ Bridge。完成页可选装 DeepSeek Harness。"
!else ifdef STANDARD
!ifdef HARNESS
!define DSH_NOTE "内含可选的 QQ 专用 DSH，默认关闭。启用需配置官方 API Key，按调用计费。缺少 WebView2 时会提示联网安装。"
!else
!define DSH_NOTE "缺少 WebView2 或 DeepSeek Harness 时会提示联网安装。"
!endif
!define MUI_WELCOMEPAGE_TEXT "欢迎安装大肥鱼管理器 ${DAFIYU_VERSION} Rust 标准完整版。$\r$\n$\r$\n已内置 SnowLuma 2.4.0、QQ Bridge、Node 和 Python。${DSH_NOTE}$\r$\n$\r$\n安装前请从托盘退出新旧管理器。覆盖安装前请停止桥接。1.x 用户请另选管理器目录。首次启动会自动复制并校验符合条件的旧项目配置、会话和记忆库，保留原项目。"
!else
!define MUI_WELCOMEPAGE_TEXT "本程序为当前用户安装 Rust 版大肥鱼管理器，保留已有配置。$\r$\n$\r$\n安装前请退出已运行的 Rust 管理器。请先从托盘退出旧版。$\r$\n$\r$\n需 Windows x64 和 Microsoft Edge WebView2。已有抖音登录需要在新版重新扫码。"
!endif
!define WELCOME_WITH_LEGACY "${MUI_WELCOMEPAGE_TEXT}$\r$\n$\r$\n安装成功后自动移除已退出且核验通过的旧版控制中心，保留配置和机器人数据。"
!undef MUI_WELCOMEPAGE_TEXT
!define MUI_WELCOMEPAGE_TEXT "${WELCOME_WITH_LEGACY}"
!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择管理器的安装目录。可更换磁盘或浏览文件夹。重新安装请沿用原目录。SnowLuma、QQ Bridge 和记忆库的位置在程序内单独设置。"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ValidateDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!ifdef FULL
!define MUI_FINISHPAGE_RUN "$INSTDIR\resources\offline\DeepSeekHarness-Setup.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "打开 DeepSeek Harness 安装向导（已有部署可跳过）"
!endif
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Var QA
Function ValidateDirectory
  ${GetRoot} "$INSTDIR" $0
  StrCmp "$INSTDIR" "$0" badDir
  StrCmp "$INSTDIR" "$0\" badDir
  IfFileExists "$INSTDIR\index.mjs" badDir
  IfFileExists "$INSTDIR\src\bridge.js" badDir
  IfFileExists "$INSTDIR\Dafiyu Control Center.exe" badDir
  IfFileExists "$INSTDIR\dafiyu-rs.exe" dirOK
  IfFileExists "$INSTDIR\*.*" 0 dirOK
  FindFirst $0 $1 "$INSTDIR\*.*"
  dirNext:
    StrCmp $1 "" dirEnd
    StrCmp $1 "." dirSkip
    StrCmp $1 ".." dirSkip
    FindClose $0
    Goto badDir
  dirSkip:
    FindNext $0 $1
    Goto dirNext
  dirEnd:
    FindClose $0
  dirOK:
    Return
  badDir:
    MessageBox MB_ICONSTOP|MB_OK "请选择空文件夹或原 Rust 管理器目录。请勿选择盘符根目录、旧版控制中心、机器人或数据目录。" /SD IDOK
    Abort
FunctionEnd
Function .onInit
  ${IfNot} ${RunningX64}
    Abort
  ${EndIf}
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ISOLATED" $R1
  IfErrors +2
    StrCpy $QA 1
FunctionEnd
Function RetireLegacy
  ; Never run on /ISOLATED installs or during uninstall.
  SetRegView 64
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\e22b07e8-41f1-544a-abab-df6850e2f618" "DisplayName"
  StrCmp $0 "" legacyDone
  ClearErrors
  DetailPrint "正在核对旧版控制中心…"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\retire-legacy.ps1" "scripts\retire-legacy.ps1"
  File "/oname=$PLUGINSDIR\legacy-files.txt" "scripts\legacy-files.txt"
  File "/oname=$PLUGINSDIR\backup-legacy.ps1" "scripts\backup-legacy.ps1"
  StrCpy $1 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToLog '"$1" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\retire-legacy.ps1" -RustRoot "$INSTDIR" -WithBackup'
  Pop $0
  StrCmp $0 0 legacyDone
  StrCmp $0 20 legacyRemoved
  StrCmp $0 10 legacyUnknown
  StrCmp $0 11 legacyBusy
  StrCpy $LegacyNote "旧版清理未完成，请检查已安装的应用和旧版启动任务。$\r$\n$\r$\n"
  Goto legacyReport
legacyBusy:
  StrCpy $LegacyNote "旧版仍在使用，已保留。请退出旧版后重新运行本安装包。$\r$\n$\r$\n"
  Goto legacyReport
legacyUnknown:
  StrCpy $LegacyNote "旧版目录或文件未通过核对，已保留原安装。$\r$\n$\r$\n"
  Goto legacyReport
legacyRemoved:
  StrCpy $LegacyNote "已备份并移除旧版控制中心，保留原有配置和机器人数据。$\r$\n$\r$\n"
legacyReport:
  DetailPrint "$LegacyNote"
legacyDone:
  SetRegView 32
  ClearErrors
FunctionEnd

Section
  SetShellVarContext current
  Call ValidateDirectory
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\dafiyu-rs.exe" 0 copy
  ClearErrors
  Rename "$INSTDIR\dafiyu-rs.exe" "$INSTDIR\dafiyu-rs.previous"
  IfErrors running
  Delete "$INSTDIR\dafiyu-rs.previous"
  Goto copy
running:
  MessageBox MB_ICONSTOP|MB_OK "请在托盘中选择仅退出管理器，然后重试安装。" /SD IDOK
  Abort
copy:
  ClearErrors
  File "stage\dafiyu-rs.exe"
  SetOutPath "$INSTDIR\resources"
!ifdef FULL
  File /r /x "WebView2-x64.exe" /x "DeepSeekHarness-Setup.exe" "stage\resources\*"
  SetOutPath "$INSTDIR\resources\offline"
  SetCompress off
  File "stage\resources\offline\DeepSeekHarness-Setup.exe"
  File "stage\resources\offline\WebView2-x64.exe"
  SetCompress auto
  IfErrors registrationFailed
  StrCmp $QA 1 webReady
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" +2
  StrCmp $0 "0.0.0.0" 0 webReady
  ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" +2
  StrCmp $0 "0.0.0.0" 0 webReady
  DetailPrint "安装 Microsoft Edge WebView2"
  ClearErrors
  ExecWait '"$INSTDIR\resources\offline\WebView2-x64.exe" /silent /install' $0
  IfErrors webFailed
  StrCmp $0 0 webReady
webFailed:
  MessageBox MB_ICONEXCLAMATION|MB_OK "WebView2 未完成安装。请在启动管理器前运行 $INSTDIR\resources\offline\WebView2-x64.exe" /SD IDOK
webReady:
!else
  File /r "stage\resources\*"
  IfErrors registrationFailed
!endif
  SetOutPath "$INSTDIR"
!ifdef STANDARD
  !include /CHARSET=UTF8 "scripts\standard.nsh"
!endif
  ClearErrors
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors registrationFailed
  InitPluginsDir
  File "/oname=$PLUGINSDIR\retire-bridge-files.cjs" "scripts\retire-bridge-files.cjs"
  File "/oname=$PLUGINSDIR\retired-4.9.json" "scripts\retired-4.9.json"
  nsExec::ExecToLog '"$INSTDIR\resources\SnowLuma\node.exe" "$PLUGINSDIR\retire-bridge-files.cjs" "$INSTDIR"'
  Pop $0
  StrCmp $0 0 +2
    DetailPrint "部分旧桥接文件未清理，请核对原安装目录。"
  ; The former @snowluma/mcp test dependency is absent in 3.0.
  ; Retire only the named package files from a prior program installation.
  IfFileExists "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\package.json" 0 oldMcpDone
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\client.d.ts"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\client.js"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\generated\catalog.d.ts"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\generated\catalog.js"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\server.d.ts"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\server.js"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\tools.d.ts"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\tools.js"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\types.d.ts"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\types.js"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\package.json"
  Delete "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\README.md"
  RMDir "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist\generated"
  RMDir "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp\dist"
  RMDir "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\mcp"
oldMcpDone:
  ClearErrors
  StrCmp $QA 1 isolated
  CreateShortcut "$DESKTOP\大肥鱼管理器 Rust.lnk" "$INSTDIR\dafiyu-rs.exe"
  CreateShortcut "$SMPROGRAMS\大肥鱼管理器 Rust.lnk" "$INSTDIR\dafiyu-rs.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "大肥鱼管理器 Rust"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${DAFIYU_VERSION}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\dafiyu-rs.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  IfErrors registrationFailed
  IfFileExists "$INSTDIR\dafiyu-rs.exe" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\dafiyu-chat.exe" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\memory-once.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\resident.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\songbook.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\full-engine.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\actions.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\observation.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\compiler.mjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\snow-host.cjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\bridge-compat.br" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\bridge-api.br" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\bridge-account.br" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\bridge-desktop.br" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\qq-bridge\src\dafiyu-core.node" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\qq-bridge\node_modules\@snowluma\sdk\package.json" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\compat\worker.cjs" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\compat\src\main\render-slot.js" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\compat\src\main\cover-cache.js" 0 registrationFailed
  IfFileExists "$INSTDIR\resources\SnowLuma\node.exe" 0 registrationFailed
  Call RetireLegacy
  Goto done
registrationFailed:
  MessageBox MB_OK|MB_ICONSTOP "新版安装未完成，已保留原管理器。请检查安装目录和写入权限。" /SD IDOK
  Abort
isolated:
  FileOpen $R0 "$INSTDIR\isolated.install" w
  FileClose $R0
done:
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\dafiyu-rs.exe"
  IfErrors 0 +3
    MessageBox MB_ICONSTOP|MB_OK "请先退出 Rust 版管理器。" /SD IDOK
    Abort
  IfFileExists "$INSTDIR\isolated.install" cleanup
  ReadRegStr $R0 HKCU "${KEY}" "InstallLocation"
  StrCmp $R0 "$INSTDIR" 0 cleanup
  Delete "$DESKTOP\大肥鱼管理器 Rust.lnk"
  Delete "$SMPROGRAMS\大肥鱼管理器 Rust.lnk"
  DeleteRegKey HKCU "${KEY}"
cleanup:
  !include "remove.tmp"
  Delete "$INSTDIR\isolated.install"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd

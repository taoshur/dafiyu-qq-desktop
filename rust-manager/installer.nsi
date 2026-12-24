Unicode true
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include x64.nsh
RequestExecutionLevel user
!ifdef FULL
SetCompressor zlib
Name "大肥鱼管理器 2.1 · Rust 完整版"
!else ifdef STANDARD
SetCompressor zlib
Name "大肥鱼管理器 2.1 · Rust 标准完整版"
!else
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Name "大肥鱼管理器 2.1 · Rust"
!endif
OutFile "dist\Dafiyu-Rust-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Dafiyu Rust"
Icon "icon.ico"
UninstallIcon "icon.ico"
VIProductVersion "2.1.0.0"
VIAddVersionKey "ProductName" "Dafiyu Rust"
VIAddVersionKey "FileDescription" "大肥鱼管理器 · Rust"
VIAddVersionKey "FileVersion" "2.1.0"
VIAddVersionKey "LegalCopyright" "Dafiyu"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DafiyuRust"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
!define MUI_ABORTWARNING
!ifdef FULL
!define MUI_WELCOMEPAGE_TEXT "本程序为当前用户安装 Windows x64 完整版，保留已有配置。$\r$\n$\r$\n重新安装前请先停止使用内置 Node 的桥接服务，再从托盘退出 Rust 管理器。$\r$\n$\r$\n系统缺少 WebView2 时将调用内置安装程序。首次部署请在管理器中确认许可并安装 SnowLuma 和 QQ Bridge。完成页可选装 DeepSeek Harness。"
!else ifdef STANDARD
!define MUI_WELCOMEPAGE_TEXT "欢迎安装大肥鱼管理器 2.1 Rust 标准完整版。$\r$\n$\r$\n已内置 SnowLuma 2.4.0、QQ Bridge、Node 和 Python。缺少 WebView2 或 DeepSeek Harness 时会提示联网安装。$\r$\n$\r$\n重新安装前请先停止使用内置 Node 的桥接服务，再从托盘退出 Rust 管理器。已有部署请保留原路径。"
!define MUI_FINISHPAGE_TEXT "请从桌面打开大肥鱼管理器。首次部署请在环境安装页阅读并接受许可，按需安装 SnowLuma 与 QQ Bridge。已有部署请先核对组件路径。$\r$\n$\r$\n若跳过了 WebView2，请在首次启动前完成安装。"
!else
!define MUI_WELCOMEPAGE_TEXT "本程序为当前用户安装 Rust 版大肥鱼管理器，保留旧版及已有配置。$\r$\n$\r$\n安装前请退出已运行的 Rust 管理器。旧版运行期间，新版以只读模式启动。$\r$\n$\r$\n需 Windows x64 和 Microsoft Edge WebView2。已有抖音登录需要在新版重新扫码。"
!endif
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
  File "stage\dafiyu-rs.exe"
  SetOutPath "$INSTDIR\resources"
!ifdef FULL
  File /r /x "WebView2-x64.exe" /x "DeepSeekHarness-Setup.exe" "stage\resources\*"
  SetOutPath "$INSTDIR\resources\offline"
  SetCompress off
  File "stage\resources\offline\DeepSeekHarness-Setup.exe"
  File "stage\resources\offline\WebView2-x64.exe"
  SetCompress auto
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
!endif
  SetOutPath "$INSTDIR"
!ifdef STANDARD
  !include "scripts\standard.nsh"
!endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  StrCmp $QA 1 isolated
  CreateShortcut "$DESKTOP\大肥鱼管理器 Rust.lnk" "$INSTDIR\dafiyu-rs.exe"
  CreateShortcut "$SMPROGRAMS\大肥鱼管理器 Rust.lnk" "$INSTDIR\dafiyu-rs.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "大肥鱼管理器 Rust"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "2.1.0"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\dafiyu-rs.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  Goto done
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

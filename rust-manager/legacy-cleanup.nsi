Unicode true
!include FileFunc.nsh
!include x64.nsh
RequestExecutionLevel user
Name "大肥鱼旧版管理器清理"
OutFile "target\Dafiyu-Legacy-Cleanup.exe"
ShowInstDetails show
Page instfiles
Var RustRoot
Var Inspect
Function .onInit
  SetRegView 64
  ReadRegStr $RustRoot HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DafiyuRust" "InstallLocation"
  StrCmp $RustRoot "" missing
  IfFileExists "$RustRoot\dafiyu-rs.exe" 0 missing
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/CHECKONLY" $1
  IfErrors +3
    StrCpy $Inspect "-InspectOnly"
    Return
  IfSilent cancel
  MessageBox MB_OKCANCEL|MB_ICONINFORMATION "请先确认新版能正常使用，已完成原数据迁移，并从托盘完全退出旧版 Dafiyu Control Center。$\r$\n$\r$\n仅处理当前用户的原版 1.2.5 或 1.3.0。将先在 %LOCALAPPDATA%\Dafiyu-Backups 备份旧程序并校验，再清理旧程序、对应快捷方式和旧版守护任务。保留机器人、配置和记忆库。$\r$\n$\r$\n备份包含个人路径与设置，请勿转发。点击确定开始。" IDOK ready
cancel:
  SetErrorLevel 13
  Abort
missing:
  MessageBox MB_OK|MB_ICONEXCLAMATION "没有找到已安装的 Rust 管理器，未清理。" /SD IDOK
  SetErrorLevel 12
  Abort
ready:
FunctionEnd
Section
  InitPluginsDir
  File "/oname=$PLUGINSDIR\retire-legacy.ps1" "scripts\retire-legacy.ps1"
  File "/oname=$PLUGINSDIR\backup-legacy.ps1" "scripts\backup-legacy.ps1"
  File "/oname=$PLUGINSDIR\legacy-files.txt" "scripts\legacy-files.txt"
  DetailPrint "正在检查旧版管理器，请稍候…"
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\retire-legacy.ps1" -RustRoot "$RustRoot" -WithBackup $Inspect'
  Pop $0
  StrCmp $Inspect "" apply
    StrCmp $0 0 checkOk
    StrCmp $0 10 unknown
    StrCmp $0 11 busy
    Goto error
checkOk:
  DetailPrint "只读检查完成。"
  SetErrorLevel 0
  Goto done
apply:
  StrCmp $0 20 removed
  StrCmp $0 0 absent
  StrCmp $0 10 unknown
  StrCmp $0 11 busy
error:
  MessageBox MB_OK|MB_ICONEXCLAMATION "清理未完成。请检查可用空间、程序文件和任务权限。返回码 $0。请保留备份。" /SD IDOK
  SetErrorLevel 12
  Goto done
busy:
  MessageBox MB_OK|MB_ICONEXCLAMATION "旧版仍在运行。请从托盘退出旧版，再运行本工具。" /SD IDOK
  SetErrorLevel 11
  Goto done
unknown:
  MessageBox MB_OK|MB_ICONEXCLAMATION "版本、文件或路径未通过核对，旧程序已保留。请勿手动删除目录。" /SD IDOK
  SetErrorLevel 10
  Goto done
absent:
  MessageBox MB_OK "未找到当前用户的旧版安装记录，未改动文件。" /SD IDOK
  SetErrorLevel 0
  Goto done
removed:
  MessageBox MB_OK "旧版已备份并移除。请继续使用「大肥鱼管理器 Rust」。备份位于 %LOCALAPPDATA%\Dafiyu-Backups 下以 legacy- 开头的文件夹内。" /SD IDOK
  SetErrorLevel 0
done:
SectionEnd

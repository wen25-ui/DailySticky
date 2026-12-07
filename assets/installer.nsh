; DailySticky NSIS 定制脚本
; 卸载时清理开机自启注册表项，避免留下指向已删除 exe 的悬空启动项。

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.dailysticky.app"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DailySticky"
!macroend

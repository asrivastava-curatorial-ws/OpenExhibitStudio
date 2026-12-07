; OpenExhibit Studio — NSIS installer hooks (Tauri 2).
; Adds a Start-menu shortcut for the Runner next to Studio's own.

!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$SMPROGRAMS\OpenExhibit Runner.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "run" "$INSTDIR\${MAINBINARYNAME}.exe" 0
  CreateShortCut "$SMPROGRAMS\OpenExhibit Runner (kiosk).lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "run --kiosk" "$INSTDIR\${MAINBINARYNAME}.exe" 0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\OpenExhibit Runner.lnk"
  Delete "$SMPROGRAMS\OpenExhibit Runner (kiosk).lnk"
!macroend

; Extra steps for the installer. Files that are in use cannot be replaced, so a running Pullio is asked
; to save its work and close first. A new start with --quit only passes that on and ends at once.

!macro PULLIO_CLOSE
  ${If} ${FileExists} "$INSTDIR\Pullio.exe"
    DetailPrint "Closing Pullio..."
    nsExec::Exec '"$INSTDIR\Pullio.exe" --quit'
    Pop $0
    ; Up to 15 seconds. The installer itself ends a Pullio that does not answer.
    ${For} $1 1 60
      nsis_tauri_utils::FindProcessCurrentUser "pullio-core.exe"
      Pop $0
      ${If} $0 <> 0
        nsis_tauri_utils::FindProcessCurrentUser "Pullio.exe"
        Pop $0
        ${If} $0 <> 0
          ${Break}
        ${EndIf}
      ${EndIf}
      Sleep 250
    ${Next}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro PULLIO_CLOSE
  ; Nothing in here belongs to the person, and an update must not mix old and new files.
  RMDir /r "$INSTDIR\core"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro PULLIO_CLOSE
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\core"
  RMDir "$INSTDIR"
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Pullio"
  ${EndIf}
!macroend

Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
BaseDir = FSO.GetParentFolderName(WScript.ScriptFullName)
HostScript = BaseDir & "\src\sidecar-host.mjs"

If Not FSO.FileExists(HostScript) Then
  MsgBox "Host script not found: " & HostScript, 16, "Deepseek Island"
  WScript.Quit 1
End If

WshShell.CurrentDirectory = BaseDir
WshShell.Run "node """ & HostScript & """", 0, False

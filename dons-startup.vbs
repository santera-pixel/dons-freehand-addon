' Starts the dons studio panel service with no console window (copy to the Startup folder to run at logon).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "node """ & here & "\bin\dons.mjs"" panel --ensure", 0, False

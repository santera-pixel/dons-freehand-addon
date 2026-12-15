' Starts the dons studio panel service at logon with no console window (copy to the Startup folder as dons-studio.vbs).
Set sh = CreateObject("WScript.Shell")
script = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.freehand\addons\dons\bin\dons.mjs"
sh.Run "node """ & script & """ panel --ensure", 0, False

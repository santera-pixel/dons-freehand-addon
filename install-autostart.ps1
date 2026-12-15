# Adds the dons studio panel service to this user's logon: copies the startup helper into the Startup folder.
$target = Join-Path ([Environment]::GetFolderPath('Startup')) 'dons-studio.vbs'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'dons-startup.vbs') -Destination $target -Force
Write-Output "logon startup: $target"

# Removes the logon startup added by install-autostart.ps1.
$target = Join-Path ([Environment]::GetFolderPath('Startup')) 'dons-studio.vbs'
if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
Write-Output "removed: $target"

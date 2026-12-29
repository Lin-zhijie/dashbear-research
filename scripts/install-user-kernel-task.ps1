param(
  [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$ConfigPath,
  [string]$TaskName = "DashBear Research Kernel - $env:USERNAME",
  [switch]$Uninstall
)

# 普通后台常驻只需要当前用户身份，不涉及系统任务，也不阻止任何写入。
$ErrorActionPreference = "Stop"
if ($env:DASHBEAR_DEV_PROFILE) { throw "Development mode does not manage Windows tasks." }
if ($Uninstall) {
  $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existingTask) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
  Write-Output "Removed login startup task '$TaskName'. The running kernel was not stopped."
  return
}
$projectFull = (Resolve-Path -LiteralPath $ProjectRoot).Path
. (Join-Path $PSScriptRoot "windows-config-path.ps1")
$ConfigPath = Resolve-DashBearConfigPath $ConfigPath
$configFull = (Resolve-Path -LiteralPath $ConfigPath).Path
$config = Get-Content -LiteralPath $configFull -Raw | ConvertFrom-Json
$legacy = $config.PSObject.Properties["enforce" + "ment"]
$legacyMode = if ($null -ne $legacy) { $legacy.Value.mode } else { $null }
if ($legacyMode -eq "windows-task" -or $config.runtime.mode -eq "windows-task") {
  throw "This config already uses a Windows task for the kernel. Do not install a second login startup owner."
}
if (-not (Test-Path -LiteralPath (Join-Path $projectFull "dist\server.js"))) {
  throw "Build the kernel before installing login startup: npm run build"
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$wrapperPath = Join-Path (Split-Path -Parent $configFull) "run-user-kernel.ps1"
$runnerPath = Join-Path $projectFull "scripts\run-kernel-background.cjs"
$homeOverride = if ($env:DASHBEAR_HOME) {
  $absoluteHome = [IO.Path]::GetFullPath($env:DASHBEAR_HOME)
  "`$env:DASHBEAR_HOME = '$($absoluteHome.Replace("'", "''"))'"
}
$wrapper = @"
$homeOverride
`$env:DASHBEAR_KERNEL_CONFIG = '$($configFull.Replace("'", "''"))'
Set-Location -LiteralPath '$($projectFull.Replace("'", "''"))'
& '$($node.Replace("'", "''"))' '$($runnerPath.Replace("'", "''"))' '$($configFull.Replace("'", "''"))'
exit `$LASTEXITCODE
"@
Set-Content -LiteralPath $wrapperPath -Value $wrapper -Encoding UTF8
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$wrapperPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
  -Settings $settings -Description "DashBear current-user background kernel; independent of the manager" -Force | Out-Null
Write-Output "Installed login startup task '$TaskName'. Manual stop intent is preserved."

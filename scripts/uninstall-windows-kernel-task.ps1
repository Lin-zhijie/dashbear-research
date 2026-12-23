#Requires -RunAsAdministrator
param(
  [string]$ConfigPath = (Join-Path $env:LOCALAPPDATA "DashBear\research-kernel\config.json"),
  [string]$TaskName = "DashBear Research Kernel",
  [switch]$KeepAcl
)

$ErrorActionPreference = "Stop"
if ($env:DASHBEAR_DEV_PROFILE) { throw "Development mode does not manage Windows tasks." }
. (Join-Path $PSScriptRoot 'windows-acl-native.ps1')
$configFull = [System.IO.Path]::GetFullPath($ConfigPath)
# 先持久化停止意图并等待监督进程自行退出，避免它在 ACL 释放期间重启和重新加锁。
$rawConfig = Get-Content -LiteralPath $configFull -Raw | ConvertFrom-Json
$keyBytes = [Text.Encoding]::UTF8.GetBytes($configFull.ToLowerInvariant())
$sha = [Security.Cryptography.SHA256]::Create()
$key = ([BitConverter]::ToString($sha.ComputeHash($keyBytes))).Replace('-', '').ToLowerInvariant().Substring(0,12)
$runtimeDirectory = Join-Path (Split-Path -Parent $configFull) "runtime-$key"
New-Item -ItemType Directory -Force -Path $runtimeDirectory | Out-Null
[IO.File]::WriteAllText((Join-Path $runtimeDirectory 'stopped'), [DateTime]::UtcNow.ToString('o'))
$port = if ($rawConfig.port) { [int]$rawConfig.port } else { 37621 }
$deadline = [DateTime]::UtcNow.AddSeconds(10)
while ((Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $TaskName }
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw 'Kernel is still listening; ACL release was not started' }

if (Test-Path -LiteralPath $configFull) {
  $config = Get-Content -LiteralPath $configFull -Raw | ConvertFrom-Json
  if (-not $KeepAcl) {
    $ledgerPath = "$configFull.acl.json"
    if (Test-Path -LiteralPath $ledgerPath) {
      # Windows PowerShell 5.1 的 ConvertFrom-Json 不在管道中展开顶层数组。
      $entries = Get-Content -LiteralPath $ledgerPath -Raw | ConvertFrom-Json
      $failures = @()
      foreach ($entry in $entries) {
        try {
          if (-not (Test-Path -LiteralPath $entry.path)) { continue }
          # 不跟随任何路径分量的重解析点，防止卸载越界触碰其他文件。
          $walk = [IO.Path]::GetFullPath($entry.path)
          while ($walk) {
            if ((Get-Item -LiteralPath $walk -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point: $walk" }
            $walk = Split-Path -Parent $walk
          }
          $acl = Get-Acl -LiteralPath $entry.path
          foreach ($rule in @($acl.Access)) {
            if ($rule.IsInherited -or $rule.AccessControlType -ne 'Deny') { continue }
            $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
            $recordedSid = if ($entry.sid) { $entry.sid } else { 'S-1-5-32-545' }
            if ($sid -eq $recordedSid -and [int]$rule.FileSystemRights -eq [int]$entry.rights) { $acl.RemoveAccessRuleSpecific($rule) }
          }
          Set-DashBearAcl $entry.path $acl
        } catch { $failures += "$($entry.path): $($_.Exception.Message)" }
      }
      if ($failures.Count) { throw "ACL release incomplete; config remains enabled: $($failures -join '; ')" }
      # 先释放所有拒绝 ACE，再恢复原所有者，避免提前恢复普通所有者的隐含改 ACL 权限。
      foreach ($entry in @($entries | Where-Object { $_.originalOwner } | Sort-Object { $_.path.Length } -Descending)) {
        if (-not (Test-Path -LiteralPath $entry.path)) { continue }
        $acl = Get-Acl -LiteralPath $entry.path
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($entry.originalOwner))
        Set-DashBearAcl $entry.path $acl
      }
      Remove-Item -LiteralPath $ledgerPath -Force
    }
  }
  $config | Add-Member -NotePropertyName runtime -NotePropertyValue ([pscustomobject]@{
    mode = "background"
  }) -Force
  $temporaryConfig = "$configFull.$PID.tmp"
  [System.IO.File]::WriteAllText($temporaryConfig, ($config | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporaryConfig -Destination $configFull -Force
}

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
Write-Output "Removed scheduled task '$TaskName'."
if ($KeepAcl) {
  Write-Output "Existing DashBear ACLs were kept because -KeepAcl was specified."
} else {
  Write-Output "DashBear-generated ACL deny entries were removed from the managed ACL ledger."
}

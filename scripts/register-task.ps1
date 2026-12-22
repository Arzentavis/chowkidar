<#
.SYNOPSIS
  Adds a Windows scheduled task that runs Chowkidar every night.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -At 23:00
.NOTES
  Remove it with: Unregister-ScheduledTask -TaskName Chowkidar
#>
param(
    [string]$At = '23:00',
    [string]$TaskName = 'Chowkidar'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $root 'dist\cli.js'
if (-not (Test-Path $cli)) {
    throw "$cli does not exist. Run 'npm.cmd run build' first."
}

# Starts node directly, because a PowerShell execution policy can block npm's own script.
$node = (Get-Command node.exe).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$cli`" run" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $At
# StartWhenAvailable catches up if the PC was off at the start time. A second copy is never started beside a running one.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 10)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Fixes SonarQube issues overnight, one pull request per fix.' | Out-Null
Write-Output "Chowkidar will run every day at $At while you are signed in."

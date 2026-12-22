<#
.SYNOPSIS
  Adds a Windows scheduled task that runs Chowkidar every night.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -At 23:00 -Hours 6.5
.NOTES
  Remove it with: Unregister-ScheduledTask -TaskName Chowkidar
#>
param(
    [string]$At = '23:00',
    # How long to keep polling SonarQube. 0 polls once and stops when the queue is empty.
    [ValidateRange(0, 24)][double]$Hours = 0,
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
$arguments = "`"$cli`" run"
if ($Hours -gt 0) {
    $arguments += ' --hours ' + $Hours.ToString([cultureinfo]::InvariantCulture)
}
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $At
# A fix that is under way when the hours are up is still finished, so the time limit leaves room for it.
$limit = New-TimeSpan -Hours (10 + [math]::Ceiling($Hours))
# StartWhenAvailable catches up if the PC was off at the start time. A second copy is never started beside a running one.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit $limit

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Fixes SonarQube issues overnight, one pull request per fix.' | Out-Null
Write-Output "Chowkidar will run every day at $At while you are signed in."

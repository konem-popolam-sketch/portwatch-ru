# Registers (or replaces) the task that keeps the Russian PortWatch VI in step with the original site.
# Runs tools\sync-now.cmd every 3 hours, right after logon as well, in the user's own session.
# Kept ASCII-only on purpose: PowerShell 5.1 reads .ps1 files as ANSI, which mangles Cyrillic.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$cmd = Join-Path $root 'tools\sync-now.cmd'
$name = 'PortWatch VI RU - sync'

$action = New-ScheduledTaskAction -Execute $cmd -WorkingDirectory $root
$daily = New-ScheduledTaskTrigger -Daily -At 00:05
$daily.Repetition = (New-ScheduledTaskTrigger -Once -At 00:05 -RepetitionInterval (New-TimeSpan -Hours 3) -RepetitionDuration (New-TimeSpan -Days 1)).Repetition
$logon = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $name -Action $action -Trigger @($daily, $logon) -Settings $settings `
  -Description 'Pulls fresh PortWatch VI data and translates new entries into Russian every 3 hours.' -Force | Out-Null

$task = Get-ScheduledTask -TaskName $name
[pscustomobject]@{
  Task = $task.TaskName
  State = $task.State
  Action = $cmd
  NextRun = (Get-ScheduledTaskInfo -TaskName $name).NextRunTime
} | Format-List

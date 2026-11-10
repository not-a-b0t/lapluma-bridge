$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Show-Task($n) {
  Write-Output ("=== task $n ===")
  try {
    $t = Get-ScheduledTask -TaskName $n -ErrorAction Stop
    $i = Get-ScheduledTaskInfo -TaskName $n
    Write-Output ("state=" + $t.State + " lastRun=" + $i.LastRunTime + " lastResult=" + $i.LastTaskResult + " nextRun=" + $i.NextRunTime)
    $t.Actions | ForEach-Object { Write-Output ("action: " + $_.Execute + " " + $_.Arguments + " | " + $_.WorkingDirectory) }
  } catch { Write-Output ("ERR " + $_.Exception.Message) }
}
Show-Task 'SnowLuma'
Show-Task 'QQ-Bridge'
Show-Task 'QQ-Watchdog'
Show-Task 'QQ-ImgService'
Show-Task 'DSH-Web'
Write-Output '=== SnowLuma ports ==='
netstat -ano -p tcp | Select-String ':3000|:3001|:5099'
Write-Output '=== SnowLuma dir ==='
Get-ChildItem 'C:\SnowLuma-v2.2.0-win-x64' -Force | Select-Object LastWriteTime,Length,Name | Format-Table -AutoSize | Out-String -Width 200
Write-Output '=== SnowLuma logs (recent files) ==='
Get-ChildItem 'C:\SnowLuma-v2.2.0-win-x64' -Recurse -Include '*.log','*.out','*.err' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object {
  Write-Output ('--- ' + $_.FullName + ' (' + $_.LastWriteTime + ') ---')
  Get-Content $_.FullName -Tail 25 -Encoding UTF8 -ErrorAction SilentlyContinue
}
Write-Output '=== webui 5099 ==='
try { $r = Invoke-WebRequest 'http://127.0.0.1:5099/' -UseBasicParsing -TimeoutSec 8; 'webui status=' + $r.StatusCode } catch { 'webui ERR ' + $_.Exception.Message }
Write-Output '=== bridge log tail 40 ==='
Get-Content 'C:\qq-bridge\state\bridge.log' -Tail 40 -Encoding UTF8
Write-Output '=== done ==='

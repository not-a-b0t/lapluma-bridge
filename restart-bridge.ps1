# Restart the QQ bridge on the server (runs there via ssh).
$ErrorActionPreference = 'Continue'
$task = 'QQ-Bridge'

Write-Output '=== restart-bridge ==='
& schtasks /End /TN $task 2>&1 | Out-String | Write-Output
Start-Sleep -Seconds 2

Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'bridge\.js' } |
    ForEach-Object { Write-Output ('kill bridge pid ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2

$lock = 'C:\qq-bridge\state\bridge.lock'
if (Test-Path $lock) { Remove-Item $lock -Force -ErrorAction SilentlyContinue; Write-Output 'lock removed' }

& schtasks /Run /TN $task 2>&1 | Out-String | Write-Output
Start-Sleep -Seconds 12

$alive = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'bridge\.js' }).Count
Write-Output ('bridge processes: ' + $alive)
if (Test-Path 'C:\qq-bridge\state\bridge.log') {
    Write-Output '--- bridge.log tail ---'
    Get-Content 'C:\qq-bridge\state\bridge.log' -Tail 8 -Encoding UTF8 -ErrorAction SilentlyContinue | Write-Output
}

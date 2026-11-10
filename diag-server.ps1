$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Write-Output '=== date ==='
Get-Date -Format o
Write-Output '=== node processes ==='
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,CreationDate,CommandLine | Format-List
Write-Output '=== listening ports ==='
netstat -ano -p tcp | Select-String 'LISTENING' | Select-String ':3100|:3000|:3001|:6792|:5099|:9880|:9881|:19885'
Write-Output '=== scheduled tasks ==='
schtasks /Query /FO LIST | Select-String 'TaskName|Status|Next Run' | Select-String 'QQ|Bridge|TTS|Snow|dsh|DSH|super' -Context 0,2
Write-Output '=== C:\qq-bridge files ==='
Get-ChildItem 'C:\qq-bridge' -Force | Select-Object LastWriteTime,Length,Name | Format-Table -AutoSize | Out-String -Width 200
Write-Output '=== config allow ==='
if (Test-Path 'C:\qq-bridge\config.json') {
  $c = Get-Content 'C:\qq-bridge\config.json' -Raw
  $m = [regex]::Matches($c, '"allow"\s*:\s*\{[\s\S]*?\}\s*,')
  if ($m.Count -gt 0) { $m[0].Value } else { 'allow block not found' }
}
Write-Output '=== bridge patch marker ==='
if (Test-Path 'C:\qq-bridge\src\bridge.js') { (Select-String -Path 'C:\qq-bridge\src\bridge.js' -Pattern 'superagentDispatch|superagentChatUntil' | Select-Object -First 3 | ForEach-Object { $_.LineNumber.ToString() + ': ' + $_.Line.Trim() }) -join "`n" }
Write-Output '=== bridge log tail ==='
if (Test-Path 'C:\qq-bridge\state\bridge.log') { Get-Content 'C:\qq-bridge\state\bridge.log' -Tail 30 -Encoding UTF8 }
Write-Output '=== superagent token ==='
if (Test-Path 'C:\qq-bridge\state\superagent-token.txt') { 'exists len=' + (Get-Content 'C:\qq-bridge\state\superagent-token.txt' -Raw).Trim().Length } else { 'missing' }
Write-Output '=== 19885 health (reverse tunnel to local manual-bridge) ==='
try { (Invoke-WebRequest 'http://127.0.0.1:19885/health' -UseBasicParsing -TimeoutSec 8).Content } catch { 'ERR ' + $_.Exception.Message }
Write-Output '=== git status of bridge ==='
if (Test-Path 'C:\qq-bridge\.git') { & 'C:\Program Files\Git\cmd\git.exe' -C 'C:\qq-bridge' status -sb 2>&1 } else { 'no git' }
Write-Output '=== done ==='

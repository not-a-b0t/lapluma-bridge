$ErrorActionPreference = 'Stop'
$dir = 'C:\Users\Administrator\.dsh\profiles\desktop'
$pc = Join-Path $dir 'cordis.patch.yml'
$bak = Get-ChildItem $dir -Filter 'cordis.patch.yml.bak-tokenopt-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $bak) { Write-Host '[X] no backup found'; exit 1 }
$raw = [System.IO.File]::ReadAllText($pc)
if ($raw -notmatch 'thresholdRatio') { Write-Host '[OK] already unoptimised'; exit 0 }
Copy-Item $bak.FullName $pc -Force
$after = [System.IO.File]::ReadAllText($pc)
if ($after -match 'thresholdRatio') { Write-Host '[X] still contains thresholdRatio'; exit 2 }
Write-Host ('[OK] restored ' + $bak.Name)
$c = Get-NetTCPConnection -LocalPort 6792 -State Listen -ErrorAction SilentlyContinue
if ($c) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 5
& schtasks /run /tn 'DSH-Web' | Out-Null
Write-Host '[OK] DSH restart triggered, wait ~45s'

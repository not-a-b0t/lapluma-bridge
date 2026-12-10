$ErrorActionPreference = 'Continue'
$root = 'C:\Users\Administrator\qq-bridge'
$node = 'C:\Users\Administrator\nodejs\node.exe'
$state = Join-Path $root 'state'

function Start-Svc {
  param($Name, $File, $SvcArgs, $WorkDir, $OutLog, $ErrLog)
  try {
    $existing = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue
    $p = Start-Process -FilePath $File -ArgumentList $SvcArgs -WorkingDirectory $WorkDir `
      -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog -WindowStyle Hidden -PassThru
    Write-Host "[boot] $Name started pid=$($p.Id)"
  } catch {
    Write-Host "[boot] $Name FAILED: $($_.Exception.Message)"
  }
}

# 1) DSH web (6792) — headless, separate 'web' profile from the GUI's desktop profile
$env:ELECTRON_RUN_AS_NODE = '1'
Start-Svc 'dsh-web' 'D:\DSH\DSH NEXT\DSH NEXT.exe' `
  '"D:\DSH\DSH NEXT\resources\app.asar\lib\desktop-cli.js" web --port 6792 --no-open' `
  $root (Join-Path $state 'dsh-web.out.log') (Join-Path $state 'dsh-web.err.log')
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Sleep -Seconds 12

# 2) image service (8899)
Start-Svc 'img' $node 'img\img_service.mjs' $root (Join-Path $state 'img.out.log') (Join-Path $state 'img.err.log')

# 3) TTS (19880)
$env:FEATHER_TTS_PORT = '19880'
Start-Svc 'tts' $node 'edge-tts\server.mjs' $root (Join-Path $state 'tts.out.log') (Join-Path $state 'tts.err.log')
Remove-Item Env:\FEATHER_TTS_PORT -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

# 4) bridge (3100)
Remove-Item (Join-Path $state 'bridge.lock') -Force -ErrorAction SilentlyContinue
Start-Svc 'bridge' $node 'src\bridge.js' $root (Join-Path $state 'bridge.out.log') (Join-Path $state 'bridge.err.log')
Start-Sleep -Seconds 15

# 5) watchdog
Start-Svc 'watchdog' $node 'watchdog.mjs' $root (Join-Path $state 'watchdog.out.log') (Join-Path $state 'watchdog.err.log')

Write-Host '[boot] done'

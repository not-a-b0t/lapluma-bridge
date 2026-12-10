import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
for (const extra of [[], ['-Sta'], ['-Mta']]) {
  const out = 'C:/Users/Administrator/qq-bridge/edge-tts/spawn-' + (extra[0] || 'plain') + '.wav';
  const args = ['-NoProfile','-ExecutionPolicy','Bypass', ...extra, '-File','C:/Users/Administrator/qq-bridge/edge-tts/sapi.ps1','-TextFile','C:/Users/Administrator/qq-bridge/edge-tts/probe.txt','-OutFile',out];
  const r = spawnSync('powershell.exe', args, { timeout: 60000 });
  const size = fs.existsSync(out) ? fs.statSync(out).size : -1;
  console.log((extra[0]||'plain'), 'status=', r.status, 'size=', size, 'err=', r.stderr.toString().slice(0,200));
}

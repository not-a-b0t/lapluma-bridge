import fs from 'node:fs';
import zlib from 'node:zlib';
const dir='C:/Users/Administrator/.dsh/sessions/--C-qq-bridge-state-agents--';
for (const name of fs.readdirSync(dir)) {
  const p = dir + '/' + name + '/session.v4.jsonl.zstd';
  if (!fs.existsSync(p)) continue;
  const buf = fs.readFileSync(p);
  const magic = Buffer.from([0x28,0xb5,0x2f,0xfd]);
  const idx=[]; let i=buf.indexOf(magic);
  while(i!==-1){idx.push(i);i=buf.indexOf(magic,i+1);}
  let out='';
  for(let k=0;k<idx.length;k++){ const end=k+1<idx.length?idx[k+1]:buf.length; try{ out+=zlib.zstdDecompressSync(buf.subarray(idx[k],end)).toString('utf8'); }catch{} }
  const counts = {};
  for (const m of out.matchAll(/\"name\":\"([a-z0-9_]+)\"/g)) counts[m[1]] = (counts[m[1]]||0)+1;
  const top = Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,15);
  console.log('###', name, 'chars', out.length);
  console.log('  top names:', top.map(([k,v])=>k+'='+v).join(', '));
  console.log('  has ops_ :', out.includes('ops_'), ' has qq_ :', out.includes('qq_'), ' has mcp__:', out.includes('mcp__'));
}

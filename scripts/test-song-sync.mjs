// 曲库实时同步回归（离线）：只碰临时目录，不读生产 config、不连远端服务器。
//
// 钉住的行为：
//   ① 只扫目录顶层、只认常见音频，隐藏的 .publish-* 临时文件不算；
//   ② 训练/拷贝中的半成品要等「大小 + 修改时间」稳定后才处理；
//   ③ 状态文件按签名去重：重启不会重复入库、重复上传；
//   ④ scp 参数拼装与失败文案；上传失败不会被记成已同步；
//   ⑤ 守护进程真的能在新文件出现后几秒内把它按规范名收进语音库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installLibrarySong } from '../src/song-library.js';
import {
  FileStabilityTracker,
  SyncState,
  buildRemoteUploadArgs,
  fileSignature,
  findScpBinary,
  isSyncableAudio,
  listAudioFiles,
  parseRemoteSpec,
  syncPass,
  uploadSongToRemote
} from '../src/song-sync.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ` — ${extra}` : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`); }
}
function throws(fn, pattern, name) {
  try {
    fn();
    ok(false, name, '没有抛错');
  } catch (error) {
    ok(pattern.test(String(error?.message ?? error)), name, String(error?.message ?? error));
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function touch(dir, name, bytes = 1024, mtimeMs = null) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.alloc(bytes, 7));
  if (mtimeMs != null) fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
  return file;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-song-sync-test-'));
const training = path.join(tmp, '训练输出');
const library = path.join(tmp, 'audio');

console.log('## 候选扫描');
{
  fs.mkdirSync(training, { recursive: true });
  fs.mkdirSync(path.join(training, '子目录'), { recursive: true });
  touch(training, '羽毛笔-翻唱-晴天.mp3', 100);
  touch(training, '羽毛笔-群青.WAV', 200);
  touch(training, '歌词.txt', 10);
  touch(training, '.publish-123.mp3', 10);
  touch(path.join(training, '子目录'), '羽毛笔-翻唱-嵌套.mp3', 10);

  ok(isSyncableAudio('a.mp3'), 'mp3 是候选');
  ok(isSyncableAudio('a.MP3'), '扩展名大小写不敏感');
  ok(!isSyncableAudio('.publish-1.mp3'), '隐藏的原子写临时文件不是候选');
  ok(!isSyncableAudio('a.txt'), '文本不是候选');
  ok(!isSyncableAudio('a'), '无扩展名不是候选');

  const names = listAudioFiles(training).map((file) => file.fileName);
  ok(names.length === 2, '目录顶层只收音频（隐藏临时文件不算）', names.join('、'));
  ok(names.includes('羽毛笔-翻唱-晴天.mp3') && names.includes('羽毛笔-群青.WAV'), '中文名 + 大写扩展名');
  ok(!names.includes('羽毛笔-翻唱-嵌套.mp3'), '不递归子目录');
  ok(listAudioFiles(path.join(tmp, '不存在')).length === 0, '目录不存在时返回空');
}

console.log('## 稳定判定（半成品不进库）');
{
  let clock = 1_000;
  const tracker = new FileStabilityTracker({ settleMs: 2000, now: () => clock });
  const file = { path: path.join(tmp, 'a.mp3'), bytes: 10, mtimeMs: 1_000 };
  ok(tracker.settled([file]).length === 0, '第一次见到不处理');
  clock = 2_000;
  ok(tracker.settled([file]).length === 0, '稳定不足 settleMs 不处理');
  clock = 3_000;
  ok(tracker.settled([file]).length === 1, '连续稳定后处理一次');
  ok(tracker.settled([file]).length === 0, '同一签名不重复处理');

  tracker.retry(file.path);
  ok(tracker.settled([file]).length === 1, '处理失败后 retry 可重试');

  const grown = { ...file, bytes: 20 };
  clock = 4_000;
  ok(tracker.settled([grown]).length === 0, '大小变化后重新计时');
  clock = 6_000;
  ok(tracker.settled([grown]).length === 1, '稳定后重新处理新内容');

  const empty = { ...file, bytes: 0, path: path.join(tmp, 'empty.mp3') };
  ok(tracker.settled([empty]).length === 0, '空文件不处理');

  // 跨机拷贝 / 时钟回拨可能带来「未来」的修改时间，不能因此永远不处理
  const future = { ...file, path: path.join(tmp, 'future.mp3'), mtimeMs: 10_000 };
  clock = 7_000;
  ok(tracker.settled([future]).length === 0, '未来修改时间第一次不处理');
  clock = 9_000;
  ok(tracker.settled([future]).length === 1, '未来修改时间不会永久卡住');
}

console.log('## 状态去重');
{
  const statePath = path.join(tmp, 'state', 'song-sync.json');
  const state = new SyncState(statePath).load();
  ok(state.uploadedSignature('羽毛笔-翻唱-晴天.mp3') === null, '新状态没有记录');
  state.markUploaded('羽毛笔-翻唱-晴天.mp3', { bytes: 10, mtimeMs: 1_000 });
  state.markInstalled(path.join(training, '羽毛笔-翻唱-晴天.mp3'), { bytes: 10, mtimeMs: 1_000 });
  ok(state.save() === true, '有变化时写状态');
  ok(fs.existsSync(statePath), '状态文件落盘');
  ok(state.save() === false, '没有变化不重复写');
  const reloaded = new SyncState(statePath).load();
  ok(reloaded.uploadedSignature('羽毛笔-翻唱-晴天.mp3') === fileSignature({ bytes: 10, mtimeMs: 1_000 }), '上传记录可恢复');
  ok(reloaded.installedSignature(path.join(training, '羽毛笔-翻唱-晴天.mp3')) === fileSignature({ bytes: 10, mtimeMs: 1_000 }), '入库记录可恢复');
  ok(reloaded.uploadedSignature('羽毛笔-翻唱-晴天.mp3') !== fileSignature({ bytes: 11, mtimeMs: 1_000 }), '大小变化后不再算已同步');

  const broken = path.join(tmp, 'state', 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  ok(new SyncState(broken).load().uploadedSignature('x.mp3') === null, '状态文件损坏按空状态处理');
  fs.writeFileSync(broken, JSON.stringify({ uploaded: { 'a.mp3': 'bad', 'b.mp3': '12:34' } }));
  const partial = new SyncState(broken).load();
  ok(partial.uploadedSignature('a.mp3') === null && partial.uploadedSignature('b.mp3') === '12:34', '非法记录被丢弃');
}

console.log('## 远端上传参数');
{
  ok(parseRemoteSpec('Administrator@host:C:/qq-bridge/audio').dir === 'C:/qq-bridge/audio', '正斜杠远端目录');
  ok(parseRemoteSpec('u@h:C:\\qq-bridge\\audio\\').dir === 'C:/qq-bridge/audio', '反斜杠 + 结尾斜杠归一');
  ok(parseRemoteSpec('u@h:/远端/语音库/audio/').host === 'u@h', '保留主机部分');
  throws(() => parseRemoteSpec('host-only'), /--remote 格式/, '缺冒号被拒绝');
  throws(() => parseRemoteSpec(':C:/audio'), /--remote 格式/, '缺主机被拒绝');
  throws(() => parseRemoteSpec('u@h:'), /--remote 格式/, '缺目录被拒绝');

  const built = buildRemoteUploadArgs({ localFile: 'C:\\tmp\\羽毛笔-翻唱-晴天.mp3', remote: 'u@h:C:\\audio', key: 'C:\\keys\\id' });
  ok(built.remotePath === 'u@h:C:/audio/羽毛笔-翻唱-晴天.mp3', '远端路径带主机且用语音库文件名', built.remotePath);
  ok(built.args.includes('-i') && built.args.includes(path.resolve('C:\\keys\\id')), '私钥进 scp 参数');
  ok(built.args[built.args.length - 1] === 'u@h:C:/audio/羽毛笔-翻唱-晴天.mp3', '远端路径是最后一个参数');
  ok(built.args.includes('BatchMode=yes') && built.args.includes('StrictHostKeyChecking=accept-new'), '批处理 + accept-new');
  ok(findScpBinary({ platform: 'linux' }) === 'scp', '非 Windows 直接用 PATH 里的 scp');

  const local = touch(tmp, '上传测试.mp3', 64);
  const calls = [];
  const fakeSpawn = (bin, args) => { calls.push({ bin, args }); return { status: 0 }; };
  const remotePath = uploadSongToRemote(local, { remote: 'u@h:C:/audio', spawn: fakeSpawn, scpPath: 'scp-fake' });
  ok(remotePath === 'u@h:C:/audio/上传测试.mp3', '上传成功返回远端路径');
  ok(calls.length === 1 && calls[0].bin === 'scp-fake', '调用注入的 scp');
  throws(() => uploadSongToRemote(local, { remote: 'u@h:C:/audio', quiet: true, spawn: () => ({ status: 255 }), scpPath: 'scp' }),
    /scp 上传失败（退出码 255）.*静默参数/, '静默模式下给出去掉静默参数的提示');
  throws(() => uploadSongToRemote(local, { remote: 'u@h:C:/audio', spawn: () => ({ error: new Error('boom') }), scpPath: 'scp' }),
    /scp 启动失败：boom/, 'scp 启动失败');
  throws(() => uploadSongToRemote(path.join(tmp, 'missing.mp3'), { remote: 'u@h:C:/audio', spawn: fakeSpawn, scpPath: 'scp' }),
    /找不到要同步的音频/, '源文件不存在');
}

console.log('## 一次同步 syncPass');
{
  const lib = path.join(tmp, 'lib-pass');
  const out = path.join(tmp, 'out-pass');
  touch(lib, '羽毛笔-翻唱-晴天.mp3', 1_200);
  touch(lib, '原曲-晴天.mp3', 900); // 不是成曲，不上传
  touch(out, '羽毛笔-群青.mp3', 4_000);
  const state = new SyncState(path.join(tmp, 'state-pass.json')).load();
  const uploads = [];
  const lines = [];
  const ctx = {
    libraryDir: lib,
    watchDirs: [out],
    remote: 'u@h:C:/audio',
    sshKey: '',
    quiet: true,
    once: true,
    dryRun: false,
    state,
    tracker: new FileStabilityTracker({ settleMs: 0 }),
    install: (file) => installLibrarySong(file, { dir: lib, overwrite: true }),
    log: (line) => lines.push(line),
    reportOnce: () => {},
    upload: (file, options) => {
      const built = buildRemoteUploadArgs({ localFile: file, remote: options.remote, key: options.key });
      uploads.push(built.remotePath);
      return built.remotePath;
    }
  };

  const first = syncPass(ctx);
  ok(first.installed.length === 1 && first.failed === 0, '训练目录里的成品入库一次', `${first.installed.length}`);
  ok(fs.existsSync(path.join(lib, '羽毛笔-翻唱-群青.mp3')), '按规范名写进语音库');
  ok(uploads.length === 2 && uploads.every((remotePath) => remotePath.startsWith('u@h:C:/audio/')), '两首成曲都上传，原曲不上传', uploads.join('、'));
  ok(new SyncState(path.join(tmp, 'state-pass.json')).load().uploadedSignature('羽毛笔-翻唱-群青.mp3') !== null, '上传结果落盘');

  const again = syncPass(ctx);
  ok(again.installed.length === 0 && uploads.length === 2, '同一批文件不重复入库/上传');

  // 重训同名：大小变化 → 重新上传
  const qingPath = path.join(lib, '羽毛笔-翻唱-晴天.mp3');
  fs.writeFileSync(qingPath, Buffer.alloc(2_048, 9));
  fs.utimesSync(qingPath, new Date(Date.now() + 1000), new Date(Date.now() + 1000));
  const changed = syncPass(ctx);
  ok(changed.installed.length === 0 && uploads.length === 3, '重训后的成曲重新上传');

  // dry-run：不写库、不上传、不改状态
  touch(out, '羽毛笔-新歌.mp3', 3_000);
  fs.writeFileSync(qingPath, Buffer.alloc(2_222, 3));
  fs.utimesSync(qingPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
  const dryCtx = { ...ctx, dryRun: true, state: new SyncState(path.join(tmp, 'state-dry.json')).load() };
  fs.rmSync(path.join(lib, '羽毛笔-翻唱-群青.mp3'), { force: true });
  fs.rmSync(path.join(lib, '羽毛笔-翻唱-新歌.mp3'), { force: true });
  const dry = syncPass(dryCtx);
  ok(dry.installed.length === 0 && uploads.length === 3, 'dry-run 不入库/不上传');
  ok(lines.some((line) => line.includes('[dry-run]')), 'dry-run 打印计划');
}

console.log('## CLI --once');
{
  const lib = path.join(tmp, 'lib-cli');
  const out = path.join(tmp, 'out-cli');
  const statePath = path.join(tmp, 'cli-state.json');
  fs.mkdirSync(out, { recursive: true });
  touch(out, '羽毛笔-测试歌.mp3', 2_048);
  const args = [
    path.join(ROOT, 'scripts', 'sync-song-library.mjs'),
    '--once', '--library', lib, '--watch', out, '--state', statePath, '--quiet'
  ];
  const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  const installed = path.join(lib, '羽毛笔-翻唱-测试歌.mp3');
  ok(run.status === 0, '--once 正常退出', run.stderr?.trim() ?? '');
  ok(fs.existsSync(installed), '训练成品按规范名入库');
  const firstStat = fs.statSync(installed);
  ok(JSON.parse(fs.readFileSync(statePath, 'utf8')).installed[path.resolve(path.join(out, '羽毛笔-测试歌.mp3'))] != null, '入库记录写进状态文件');

  const rerun = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  const secondStat = fs.statSync(installed);
  ok(rerun.status === 0 && secondStat.mtimeMs === firstStat.mtimeMs, '重跑不重复入库（文件没被重写）');

  const noTarget = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'sync-song-library.mjs'), '--once', '--library', lib,
    '--state', path.join(tmp, 'state-none.json'), '--quiet'
  ], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  ok(noTarget.status !== 0 && /没有同步目标/.test(noTarget.stderr ?? ''), '没有远端也没有 --watch 时报错');

  const dryRun = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'sync-song-library.mjs'), '--dry-run', '--library', lib,
    '--remote', 'u@h:C:/audio', '--state', path.join(tmp, 'state-dryrun.json')
  ], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  ok(dryRun.status === 0 && /\[dry-run\] 会同步/.test(dryRun.stdout ?? ''), '--dry-run 只打印计划');
}

console.log('## 守护进程实时入库');
{
  const lib = path.join(tmp, 'lib-daemon');
  const out = path.join(tmp, 'out-daemon');
  fs.mkdirSync(out, { recursive: true });
  const child = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'sync-song-library.mjs'),
    '--library', lib, '--watch', out, '--state', path.join(tmp, 'daemon-state.json'),
    '--poll-ms', '100', '--settle-ms', '100', '--quiet'
  ], { cwd: ROOT, stdio: 'ignore', windowsHide: true });

  try {
    await sleep(400);
    touch(out, '羽毛笔-实时歌.mp3', 3_000);
    const target = path.join(lib, '羽毛笔-翻唱-实时歌.mp3');
    let ready = false;
    for (let i = 0; i < 50; i += 1) {
      if (fs.existsSync(target)) { ready = true; break; }
      await sleep(100);
    }
    ok(ready, '新文件出现后几秒内入库');
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
}

console.log('## 接入与文档');
{
  const publish = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-song.mjs'), 'utf8');
  ok(/from '\.\.\/src\/song-sync\.js'/.test(publish) && /uploadSongToRemote/.test(publish), 'publish-song 复用同一套 scp 逻辑');
  ok(!/function localBin/.test(publish), 'publish-song 不再复制 scp 路径解析');

  const audit = fs.readFileSync(path.join(ROOT, 'scripts', 'test-audit.mjs'), 'utf8');
  ok(/test-song-sync\.mjs/.test(audit), '回归已登记进 test-audit');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  ok(typeof pkg.scripts?.['sync-songs'] === 'string', 'package.json 有 sync-songs');
  ok(typeof pkg.scripts?.['test:song-sync'] === 'string', 'package.json 有 test:song-sync');

  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
  const syncCfg = example.socialV2?.voice?.sync;
  ok(syncCfg && Array.isArray(syncCfg.watchDirs) && syncCfg.remote === '', 'config.example.json 有 voice.sync 段');

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  ok(/sync-song-library\.mjs/.test(readme), 'README 记录了实时同步用法');

  const cmdPath = path.join(ROOT, 'sync-songs.cmd');
  ok(fs.existsSync(cmdPath), '提供 Windows 启动脚本 sync-songs.cmd');
  if (fs.existsSync(cmdPath)) {
    const bytes = fs.readFileSync(cmdPath);
    ok(bytes.every((byte) => byte < 0x80), 'sync-songs.cmd 保持 ASCII（cmd 按 OEM 代码页读取）');
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);

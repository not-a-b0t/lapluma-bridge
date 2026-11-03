// 歌单 / 语音库成曲回归（离线，纯函数 + 临时目录，不读生产 config、不发消息）。
//
// 背景：歌单以前写死在人格卡里，代码只认 `羽毛笔-RVC-*.mp3`；训练成品统一改成
// `羽毛笔-翻唱-*.mp3` 后，语音库里有歌、歌单却是空的。本测试钉住：
//   ① 规范名 / 历史前缀都能识别，同名优先规范名；
//   ② 播放按实际文件路径取（不能靠歌名反推旧文件名）；
//   ③ 发布脚本的入库函数按规范名原子写入，不越出语音库、不留下半个文件；
//   ④ bridge.js 不再写死 RVC 前缀 / ROOT/audio。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SONG_PREFIX,
  findLibrarySong,
  inferSongTitle,
  installLibrarySong,
  listLibrarySongTitles,
  listLibrarySongs,
  normalizeSongExt,
  normalizeSongTitle,
  songFileName,
  songTitleFromFile
} from '../src/song-library.js';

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-song-test-'));
const library = path.join(tmp, 'audio');
const training = path.join(tmp, 'out');
fs.mkdirSync(library, { recursive: true });
fs.mkdirSync(path.join(library, 'tts'), { recursive: true });
fs.mkdirSync(training, { recursive: true });

function touch(dir, name, bytes = 1024) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.alloc(bytes, 7));
  return file;
}

const canonicalQing = touch(library, `${SONG_PREFIX}晴天.mp3`, 1000);
touch(library, '羽毛笔-RVC-晴天.mp3', 2000);           // 同名历史前缀 → 不重复、也不抢规范名
touch(library, `${SONG_PREFIX}兰亭序.wav`, 3000);
touch(library, '羽毛笔-RVC-弱水三千.mp3', 4000);       // 只有历史前缀 → legacy
touch(library, `${SONG_PREFIX}seeyouagain.mp3`, 5000);
touch(library, `${SONG_PREFIX}雨爱.mp3`, 5500);
touch(library, '羽毛笔-01-任命助理.mp3', 6000);        // 台词，不是歌
touch(library, '原曲-晴天.mp3', 7000);                 // 原曲，不是成品
touch(library, 'notes.txt', 8);
touch(path.join(library, 'tts'), 'tts-20260101.mp3', 900); // 子目录里的临时合成不进歌单

console.log('## 文件名识别');
{
  ok(songTitleFromFile('羽毛笔-翻唱-晴天.mp3') === '晴天', '规范名前缀');
  ok(songTitleFromFile('羽毛笔-RVC-弱水三千.MP3') === '弱水三千', '历史前缀 + 大小写扩展名');
  ok(songTitleFromFile('羽毛笔-01-任命助理.mp3') === null, '台词不算成曲');
  ok(songTitleFromFile('原曲-晴天.mp3') === null, '原曲不算成曲');
  ok(songTitleFromFile('羽毛笔-翻唱-晴天.txt') === null, '非音频不算成曲');
  ok(songTitleFromFile('羽毛笔-翻唱-.mp3') === null, '空歌名不算成曲');

  ok(inferSongTitle('羽毛笔-翻唱-晴天.mp3') === '晴天', 'infer: 规范名');
  ok(inferSongTitle('羽毛笔-RVC-晴天.mp3') === '晴天', 'infer: 历史前缀');
  ok(inferSongTitle('羽毛笔-晴天.mp3') === '晴天', 'infer: 训练脚本的裸前缀');
  ok(inferSongTitle('晴天_conv.wav') === '晴天', 'infer: 去掉 _conv 中间产物后缀');
  ok(inferSongTitle('晴天-cover.mp3') === '晴天', 'infer: 去掉 -cover 后缀');

  ok(normalizeSongTitle('  羽毛笔-翻唱-  晴天  ') === '晴天', '规范歌名会剥前缀和空白');
  ok(normalizeSongTitle('../../evil') === 'evil', '歌名里的路径分隔符被清掉');
  ok(normalizeSongTitle('a/b\\c:d*e?f') === 'a b c d e f', '路径 / Windows 保留字符被替换');
  throws(() => normalizeSongTitle('   '), /歌名不能为空/, '空歌名被拒绝');
  throws(() => normalizeSongTitle('x'.repeat(81)), /歌名太长/, '超长歌名被拒绝');

  ok(songFileName('晴天') === '羽毛笔-翻唱-晴天.mp3', 'songFileName 默认 mp3');
  ok(songFileName('晴天', 'wav') === '羽毛笔-翻唱-晴天.wav', 'songFileName 接受无点扩展名');
  ok(normalizeSongExt('.MP3') === '.mp3', '扩展名大小写归一');
  throws(() => normalizeSongExt('.exe'), /只接受常见音频格式/, '非音频扩展名被拒绝');
}

console.log('## 扫描歌单');
{
  const songs = listLibrarySongs(library);
  const titles = songs.map((song) => song.title);
  ok(titles.includes('晴天') && titles.includes('兰亭序') && titles.includes('弱水三千') && titles.includes('seeyouagain'),
    '规范名和历史前缀都进歌单', titles.join('、'));
  ok(!titles.includes('任命助理') && !titles.some((t) => t.startsWith('01')), '命名台词不进歌单');
  ok(!titles.includes('原曲-晴天'), '原曲不进歌单');
  ok(songs.filter((song) => song.title === '晴天').length === 1, '同名只保留一条');
  const qing = songs.find((song) => song.title === '晴天');
  ok(qing?.path === canonicalQing, '同名时用规范名文件（不是历史 RVC 文件）', path.basename(qing?.path ?? ''));
  ok(qing?.legacy === false, '规范名条目标记 legacy=false');
  ok(songs.find((song) => song.title === '弱水三千')?.legacy === true, '只有历史前缀时 legacy=true');
  ok(!songs.some((song) => song.path.includes(`${path.sep}tts${path.sep}`)), 'tts/ 子目录不进歌单');
  ok(titles.join('|') === [...titles].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')).join('|'), '歌单按歌名稳定排序');
  ok(listLibrarySongTitles(path.join(tmp, 'missing')).length === 0, '目录不存在时歌单为空');
}

console.log('## 按歌名查找（播放）');
{
  ok(findLibrarySong(library, '晴天')?.path === canonicalQing, '精确匹配');
  ok(findLibrarySong(library, '晴天|歌词')?.path === canonicalQing, '忽略 sing: 后面的歌词部分');
  ok(findLibrarySong(library, 'sing:晴天')?.path === canonicalQing, '去掉 sing: 前缀');
  ok(findLibrarySong(library, 'SEEYOUAGAIN')?.title === 'seeyouagain', '忽略大小写');
  ok(findLibrarySong(library, 'see you again')?.title === 'seeyouagain', '忽略空格（歌名写法的常见差异）');
  ok(findLibrarySong(library, '唱一下晴天')?.title === '晴天', '问句里包含歌名');
  ok(findLibrarySong(library, '雨')?.title === '雨爱', '部分歌名取最短命中（雨 → 雨爱）');
  ok(findLibrarySong(library, '不存在的歌') === null, '找不到时返回 null');
  ok(findLibrarySong(library, '') === null, '空查询返回 null');
}

console.log('## 发布入库');
{
  const src = touch(training, '羽毛笔-群青.mp3', 1234);
  const first = installLibrarySong(src, { dir: library });
  ok(first.title === '群青' && first.fileName === '羽毛笔-翻唱-群青.mp3', '未带前缀的训练产物按规范名入库', first.fileName);
  ok(first.path === path.join(library, '羽毛笔-翻唱-群青.mp3'), '入库路径在语音库目录内');
  ok(fs.readFileSync(first.path).length === 1234, '内容完整复制');
  ok(first.replaced === false, '首次入库不算替换');

  // 重训：同名默认覆盖
  fs.writeFileSync(src, Buffer.alloc(4321, 9));
  const second = installLibrarySong(src, { dir: library });
  ok(second.replaced === true && fs.readFileSync(second.path).length === 4321, '重训同名默认原子替换旧成品');

  // 保守模式：不覆盖时加后缀
  const third = installLibrarySong(src, { dir: library, overwrite: false });
  ok(third.fileName === '羽毛笔-翻唱-群青-2.mp3', '--no-overwrite 时加 -2 后缀', third.fileName);
  ok(fs.existsSync(third.path) && fs.existsSync(second.path), '旧成品仍在');

  // 显式歌名 + 路径穿越清理
  const named = installLibrarySong(src, { dir: library, title: '../../别处/坏名字' });
  ok(path.dirname(named.path) === library, '显式歌名不能把文件写出语音库');
  ok(!/[/\\]/.test(named.title), '显式歌名里的路径分隔符被清理');

  // 已在库里的同一文件：不复制
  const same = installLibrarySong(named.path, { dir: library, title: named.title });
  ok(same.unchanged === true, '重复发布库内同一文件是幂等的');

  // 目录输入由 CLI 展开；这里验证非音频/缺失文件被拒绝
  throws(() => installLibrarySong(path.join(training, 'missing.mp3'), { dir: library }), /找不到/, '缺失文件被拒绝');
  const txt = path.join(training, '歌词.txt');
  fs.writeFileSync(txt, 'x');
  throws(() => installLibrarySong(txt, { dir: library }), /必须是常见音频/, '非音频文件被拒绝');
  const empty = path.join(training, '羽毛笔-空.mp3');
  fs.writeFileSync(empty, Buffer.alloc(0));
  throws(() => installLibrarySong(empty, { dir: library }), /空文件/, '空文件被拒绝');

  const leftovers = fs.readdirSync(library).filter((name) => name.startsWith('.publish-'));
  ok(leftovers.length === 0, '原子写入不留下临时文件', leftovers.join('、'));
}

console.log('## bridge.js 接入（静态检查）');
{
  const bridge = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
  ok(/from '\.\/song-library\.js'/.test(bridge), 'bridge 引用了 song-library');
  ok(/listLibrarySongTitles\(coverAudioDir\(\)\)/.test(bridge), 'listCoverSongs 走语音库扫描');
  ok(/findLibrarySong\(coverAudioDir\(\), name\)/.test(bridge), 'findCoverFile 走实际文件查找');
  ok(/return voiceCfg\(\)\.dir/.test(bridge), 'coverAudioDir 跟随 socialV2.voice.dir');
  ok(!/startsWith\('羽毛笔-RVC-'\)/.test(bridge), '不再写死 RVC 前缀');
  ok(/coverSongs\.join\('、'\)/.test(bridge), '提示词里的【能唱的歌】仍由扫描结果生成');
  ok(/songs: listCoverSongs\(\)/.test(bridge), '/api/voice/list 暴露同一份歌单（便于核对同步）');
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);

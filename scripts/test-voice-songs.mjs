// 歌单 / 语音库成曲回归（离线，纯函数 + 临时目录，不读生产 config、不发消息）。
//
// 背景：歌单以前写死在人格卡里，代码只认 `羽毛笔-RVC-*.mp3`；训练成品统一改成
// `羽毛笔-翻唱-*.mp3` / `纯音乐-*.mp3` 后，语音库里有歌、歌单却是空的。本测试钉住：
//   ① 规范名 / 历史前缀 / 压缩包风格都能识别，同名优先规范名；
//   ② 播放按实际文件路径取（不能靠歌名反推旧文件名）；
//   ③ 分类（翻唱 / 纯音乐）、随机、按歌手查找；
//   ④ 发布脚本的入库函数按规范名原子写入，不越出语音库、不留下半个文件；
//   ⑤ bridge.js 不再写死 RVC 前缀 / ROOT/audio，提示词按分类生成。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INSTRUMENTAL_PREFIX,
  SONG_CATEGORIES,
  SONG_META_FILE,
  SONG_PREFIX,
  findLibrarySong,
  formatSongMenu,
  groupLibrarySongs,
  inferSongTitle,
  installLibrarySong,
  listLibrarySongTitles,
  listLibrarySongs,
  normalizeSongCategory,
  normalizeSongExt,
  normalizeSongTitle,
  parseSongCategory,
  parseSongFileName,
  readSongMeta,
  songCategoryFromFile,
  songFileName,
  songMenuGroups,
  songTitleFromFile,
  writeSongMeta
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
touch(library, `${INSTRUMENTAL_PREFIX}光州小曲.mp3`, 5600); // 纯音乐也是可点播成品
touch(library, '关羽之歌(纯音乐).mp3', 5700);           // 压缩包风格：<歌名>(纯音乐)
touch(library, '羽毛笔-01-任命助理.mp3', 6000);        // 台词，不是歌
touch(library, '原曲-晴天.mp3', 7000);                 // 原曲，不是成品
touch(library, 'notes.txt', 8);
touch(path.join(library, 'tts'), 'tts-20260101.mp3', 900); // 子目录里的临时合成不进歌单

console.log('## 文件名识别与分类');
{
  ok(songTitleFromFile('羽毛笔-翻唱-晴天.mp3') === '晴天', '规范名前缀');
  ok(songTitleFromFile('羽毛笔-RVC-弱水三千.MP3') === '弱水三千', '历史前缀 + 大小写扩展名');
  ok(songTitleFromFile('羽毛笔-01-任命助理.mp3') === null, '台词不算成曲');
  ok(songTitleFromFile('原曲-晴天.mp3') === null, '原曲不算成曲');
  ok(songTitleFromFile('羽毛笔-翻唱-晴天.txt') === null, '非音频不算成曲');
  ok(songTitleFromFile('羽毛笔-翻唱-.mp3') === null, '空歌名不算成曲');

  ok(parseSongFileName('羽毛笔-翻唱-晴天.mp3')?.category === '翻唱', '规范名分类＝翻唱');
  ok(songCategoryFromFile('羽毛笔-RVC-晴天.mp3') === '翻唱', '历史前缀分类＝翻唱');
  ok(parseSongFileName('纯音乐-光州小曲.mp3')?.category === '纯音乐', '纯音乐前缀分类＝纯音乐');
  const zip = parseSongFileName('光州小曲(纯音乐).mp3');
  ok(zip?.title === '光州小曲' && zip?.category === '纯音乐' && zip?.zipStyle === true, '压缩包风格 (纯音乐) 可识别', JSON.stringify(zip));
  ok(parseSongFileName('弱水三千(梨花飘落在你窗前).mp3') === null, '括号副标题不是分类标注，不算成品');
  ok(parseSongFileName('光州小曲（纯音乐）.mp3')?.category === '纯音乐', '全角括号也认');
  ok(parseSongCategory('伴奏') === '纯音乐', '口语「伴奏」归到纯音乐');
  throws(() => normalizeSongCategory('摇滚'), /不认识的歌曲分类/, '未知分类被拒绝');

  ok(inferSongTitle('羽毛笔-翻唱-晴天.mp3') === '晴天', 'infer: 规范名');
  ok(inferSongTitle('羽毛笔-RVC-晴天.mp3') === '晴天', 'infer: 历史前缀');
  ok(inferSongTitle('纯音乐-光州小曲.mp3') === '光州小曲', 'infer: 纯音乐前缀');
  ok(inferSongTitle('光州小曲(纯音乐).mp3') === '光州小曲', 'infer: 压缩包风格');
  ok(inferSongTitle('羽毛笔-晴天.mp3') === '晴天', 'infer: 训练脚本的裸前缀');
  ok(inferSongTitle('晴天_conv.wav') === '晴天', 'infer: 去掉 _conv 中间产物后缀');
  ok(inferSongTitle('晴天-cover.mp3') === '晴天', 'infer: 去掉 -cover 后缀');

  ok(normalizeSongTitle('  羽毛笔-翻唱-  晴天  ') === '晴天', '规范歌名会剥前缀和空白');
  ok(normalizeSongTitle('光州小曲(纯音乐)') === '光州小曲', '歌名会剥掉分类标注');
  ok(normalizeSongTitle('../../evil') === 'evil', '歌名里的路径分隔符被清掉');
  ok(normalizeSongTitle('a/b\\c:d*e?f') === 'a b c d e f', '路径 / Windows 保留字符被替换');
  throws(() => normalizeSongTitle('   '), /歌名不能为空/, '空歌名被拒绝');
  throws(() => normalizeSongTitle('x'.repeat(81)), /歌名太长/, '超长歌名被拒绝');

  ok(songFileName('晴天') === '羽毛笔-翻唱-晴天.mp3', 'songFileName 默认翻唱 + mp3');
  ok(songFileName('晴天', 'wav') === '羽毛笔-翻唱-晴天.wav', 'songFileName 接受无点扩展名');
  ok(songFileName('光州小曲', 'mp3', '纯音乐') === '纯音乐-光州小曲.mp3', 'songFileName 按分类取前缀');
  ok(normalizeSongExt('.MP3') === '.mp3', '扩展名大小写归一');
  throws(() => normalizeSongExt('.exe'), /只接受常见音频格式/, '非音频扩展名被拒绝');
}

console.log('## 扫描歌单（分类 / 去重 / 排序）');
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

  const instrumental = songs.find((song) => song.title === '光州小曲');
  ok(instrumental?.category === '纯音乐' && path.basename(instrumental.path) === '纯音乐-光州小曲.mp3',
    '纯音乐进歌单且分类正确', path.basename(instrumental?.path ?? ''));
  const guanyu = songs.find((song) => song.title === '关羽之歌');
  ok(guanyu?.category === '纯音乐' && guanyu?.zipStyle === true, '压缩包风格纯音乐进歌单');

  const groups = groupLibrarySongs(songs);
  ok(groups.map((group) => group.category).join('|') === SONG_CATEGORIES.join('|'), '分组顺序固定为翻唱→纯音乐');
  ok(groups.find((group) => group.category === '翻唱')?.songs.length === 5, '翻唱组数量正确');
  ok(groups.find((group) => group.category === '纯音乐')?.songs.length === 2, '纯音乐组数量正确');
  ok(listLibrarySongTitles(path.join(tmp, 'missing')).length === 0, '目录不存在时歌单为空');
}

console.log('## 按歌名 / 分类 / 歌手查找（播放）');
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

  const first = { random: () => 0 };
  const any = findLibrarySong(library, '随机', first);
  ok(any && any.category === '翻唱', '「随机」在全部分类里随机（至少能返回一首）', any?.title);
  ok(findLibrarySong(library, '来一首', first)?.title != null, '「来一首」也走随机');
  ok(findLibrarySong(library, '随机播放', first)?.title != null, '「随机播放」也走随机');
  ok(findLibrarySong(library, '纯音乐', first)?.category === '纯音乐', '「纯音乐」只在纯音乐里随机');
  ok(findLibrarySong(library, '随机:翻唱', first)?.category === '翻唱', '「随机:翻唱」只在翻唱里随机');
  ok(findLibrarySong(library, '唱一首翻唱', first)?.category === '翻唱', '「唱一首翻唱」按分类随机');

  writeSongMeta(library, '晴天', { singer: '周杰伦' });
  ok(readSongMeta(library)['晴天']?.singer === '周杰伦', '歌手写入歌曲信息.json');
  ok(findLibrarySong(library, '周杰伦', first)?.title === '晴天', '按歌手点歌');
  ok(findLibrarySong(library, '唱周杰伦的', first)?.title === '晴天', '「唱周杰伦的」也能解析到歌手的歌');
  ok(findLibrarySong(library, '周杰伦的歌', first)?.title === '晴天', '「周杰伦的歌」也能解析');
  ok(fs.existsSync(path.join(library, SONG_META_FILE)), '歌曲信息.json 在语音库目录');
  ok(!listLibrarySongs(library).some((song) => song.title === SONG_META_FILE), '元数据文件不会被当成歌');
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

  // 纯音乐：分类优先于文件名，写入纯音乐前缀
  const inst = touch(training, '新纯音乐(纯音乐).mp3', 1700);
  const instSong = installLibrarySong(inst, { dir: library });
  ok(instSong.category === '纯音乐' && instSong.fileName === '纯音乐-新纯音乐.mp3', '压缩包风格按纯音乐入库', instSong.fileName);
  const forced = installLibrarySong(touch(training, '随便.mp3', 1800), { dir: library, title: '随便', category: '纯音乐' });
  ok(forced.category === '纯音乐' && forced.fileName === '纯音乐-随便.mp3', '--category 覆盖推断分类', forced.fileName);

  // 歌手：入库时写进侧车
  const withSinger = installLibrarySong(touch(training, '羽毛笔-晴天.wav', 1900), { dir: library, singer: '周杰伦' });
  ok(withSinger.singer === '周杰伦' && readSongMeta(library)['晴天']?.singer === '周杰伦', '入库时记录歌手');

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

console.log('## 歌单分类 + 例曲（报歌单不再按歌手/风格）');
{
  const songs = [
    ...Array.from({ length: 8 }, (_, i) => ({ title: `翻唱曲${i + 1}`, category: '翻唱', singer: `歌手${i + 1}` })),
    { title: '纯音乐甲', category: '纯音乐', singer: '' }
  ];
  const groups = songMenuGroups(songs, { examples: 3 });
  ok(groups.length === 2, '按分类分组（翻唱在前、纯音乐在后）');
  ok(groups[0].category === '翻唱' && groups[0].count === 8, '翻唱分类数量正确', String(groups[0]?.count));
  ok(groups[0].examples.length === 3 && groups[0].more === 5, '只给前几条例曲，其余报「还有几首」');
  ok(groups[1].category === '纯音乐' && groups[1].count === 1, '纯音乐单独一组');

  const menu = formatSongMenu(songs, { examples: 3 });
  ok(menu.includes('【翻唱】8 首：翻唱曲1、翻唱曲2、翻唱曲3…（还有 5 首）'), '翻唱一行含数量 + 例曲 + 剩余', menu);
  ok(menu.includes('【纯音乐】1 首：纯音乐甲'), '纯音乐一行不报「还有」', menu);
  ok(!/歌手1|歌手2/.test(menu), '歌单不按歌手列人名');
  ok(!/华语流行|欧美流行/.test(menu), '歌单不按风格分组');
  ok(formatSongMenu(songs, { examples: 40 }).includes('翻唱曲8'), '例曲上限足够时列全');
}

console.log('## bridge.js 接入（静态检查）');
{
  const bridge = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
  ok(/from '\.\/song-library\.js'/.test(bridge), 'bridge 引用了 song-library');
  ok(/listLibrarySongs\(vc\.dir\)/.test(bridge), '歌单/点歌走语音库实时扫描');
  ok(/findLibrarySong\(vc\.dir, text\)/.test(bridge), '点歌按实际文件查找');
  ok(/groupLibrarySongs/.test(bridge) && /formatSongMenu/.test(bridge), '歌单按分类分组 + 例曲');
  ok(/buildLiveSongLineV2\(\)/.test(bridge), '提示词里的【能唱的歌】按语音库实时生成');
  ok(/sing:歌名/.test(bridge) && /随机/.test(bridge), '点歌支持 sing: 前缀与随机点歌');
  ok(/const vc = voiceCfg\(\)/.test(bridge), '语音库目录跟随 socialV2.voice.dir');
  ok(!/startsWith\('羽毛笔-RVC-'\)/.test(bridge), '不再写死 RVC 前缀');
  ok(/url\.pathname === '\/api\/voice\/list'/.test(bridge), '/api/voice/list 暴露语音库文件');
  ok(/voices: items/.test(bridge), '/api/voice/list 返回文件明细');
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);

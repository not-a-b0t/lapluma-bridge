#!/usr/bin/env node
// 漫画下载 —— 命令行入口。
//
// 这个文件只做三件事：读配置、解析参数、把 src/ 里的真实现串起来。
// 「为什么」放命令行而不是做成库：多数人只想在自己机器上把一本下下来，
// 不想先写 20 行 JS；而真正要接 QQ 机器人的人走 adapters/onebot.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JM_DEFAULTS,
  makeOptionFile,
  collectImages,
  runJmcomic,
  explainJmFailure,
  guessAlbumTitle
} from '../src/jmcomic.js';
import { buildComicPdf, verifyComicPdf } from '../src/comic-pdf.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');

const USAGE = `漫画下载 v1.0.0

用法：
  node bin/jm.mjs <本子号>                 下载 + 拼 PDF（默认）
  node bin/jm.mjs <本子号> --no-pdf        只下载，不拼 PDF
  node bin/jm.mjs <本子号> --out <目录>    换输出目录
  node bin/jm.mjs --pdf-from <目录> [-o 文件名]   只把本地图片拼成 PDF（不联网）
  node bin/jm.mjs --check                  自检：下载器 / option.yml / 输出目录

选项：
  --out <目录>       输出根目录（默认读 config.json 的 outDir，再退到 ./漫画）
  --config <文件>    指定配置文件（默认 ./config.json）
  --no-pdf           跳过 PDF
  --keep             保留图片（默认也保留；这个参数是为将来留的，不做事）
  --verbose          把下载器的原始输出打出来
  -h, --help         看这段帮助

例子：
  node bin/jm.mjs 350234
  node bin/jm.mjs 350234 --out "D:/漫画"
`;

function parseArgs(argv) {
  const out = { id: '', out: '', config: '', pdf: true, verbose: false, check: false, pdfFrom: '', dest: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return { help: true };
    else if (a === '--check') out.check = true;
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--no-pdf') out.pdf = false;
    else if (a === '--keep') { /* 保留图片本来就是默认行为 */ }
    else if (a === '--out') out.out = argv[++i] ?? '';
    else if (a === '--config') out.config = argv[++i] ?? '';
    else if (a === '--pdf-from') out.pdfFrom = argv[++i] ?? '';
    else if (a === '-o' || a === '--dest') out.dest = argv[++i] ?? '';
    else if (a.startsWith('-')) throw new Error(`不认识的参数：${a}`);
    else if (!out.id) out.id = a;
    else throw new Error(`多给了一个参数：${a}`);
  }
  return out;
}

/** 配置优先级：命令行 > config.json > 模块默认值。 */
function loadConfig(argv) {
  const file = argv.config ? path.resolve(argv.config) : path.join(PLUGIN_ROOT, 'config.json');
  let saved = {};
  if (fs.existsSync(file)) {
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`config.json 读不了（${file}）：${error.message}`);
    }
  } else if (argv.config) {
    throw new Error(`找不到配置文件：${file}`);
  }
  const cfg = { ...JM_DEFAULTS, ...saved };
  // 相对路径一律相对插件目录 —— 换台机器、换个解压位置都不用手改配置。
  for (const key of ['exe', 'option', 'flag', 'outDir', 'pythonPath']) {
    if (typeof cfg[key] === 'string' && cfg[key] && !path.isAbsolute(cfg[key])) {
      cfg[key] = path.resolve(PLUGIN_ROOT, cfg[key]);
    }
  }
  if (argv.out) cfg.outDir = path.resolve(argv.out);
  return cfg;
}

function human(bytes) {
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
  if (bytes > 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${bytes}B`;
}

async function doCheck(cfg) {
  const lines = [];
  const exeOk = fs.existsSync(cfg.exe);
  lines.push(`${exeOk ? 'OK  ' : 'FAIL'} 下载器：${cfg.exe}`);
  if (!exeOk) lines.push('      装法：pip install jmcomic，然后把 config.json 的 exe 指向 jmcomic 或 python');
  const optOk = fs.existsSync(cfg.option);
  lines.push(`${optOk ? 'OK  ' : 'FAIL'} 下载配置：${cfg.option}`);
  if (optOk) {
    const text = fs.readFileSync(cfg.option, 'utf8');
    const hasBase = /^\s*base_dir\s*:/m.test(text);
    const hasRule = /^\s*rule\s*:/m.test(text);
    lines.push(`${hasBase && hasRule ? 'OK  ' : 'FAIL'} option.yml 结构：base_dir ${hasBase ? '有' : '缺'} / rule ${hasRule ? '有' : '缺'}`);
    if (!hasBase || !hasRule) lines.push('      用随包的 option.example.yml 复制成 option.yml 再改');
  }
  try {
    fs.mkdirSync(cfg.outDir, { recursive: true });
    fs.accessSync(cfg.outDir, fs.constants.W_OK);
    lines.push(`OK   输出目录可写：${cfg.outDir}`);
  } catch (error) {
    lines.push(`FAIL 输出目录不可写：${cfg.outDir}（${error.message}）`);
  }
  if (fs.existsSync(cfg.flag)) lines.push(`WARN 停用开关存在：${cfg.flag}（删掉才允许下载）`);
  console.log(lines.join('\n'));
  return lines.every((l) => !l.startsWith('FAIL'));
}

async function doPdfFrom(cfg, dir, dest) {
  const src = path.resolve(dir);
  const images = collectImages(src);
  if (!images.length) throw new Error(`这个目录里没有图片：${src}`);
  const out = path.resolve(dest || path.join(src, `${path.basename(src)}.pdf`));
  const report = await buildComicPdf({
    images: images.map((it) => it.file),
    outPath: out,
    title: path.basename(src),
    pythonPath: cfg.pythonPath
  });
  const check = verifyComicPdf({ file: out, expectPages: images.length });
  console.log(`图片 ${images.length} 张 → ${out}`);
  console.log(`体积 ${human(report.bytes ?? fs.statSync(out).size)}，引擎 ${report.engine ?? '未知'}，页数校验 ${check.ok ? '通过' : `失败（${check.problems.join('；')}）`}`);
  return out;
}

async function doDownload(cfg, id, wantPdf) {
  if (!/^p?\d+$/.test(id)) throw new Error(`本子号不对：${id}（只认数字，或 p 开头的章节号）`);
  if (fs.existsSync(cfg.flag)) throw new Error(`漫画下载被停用了：删掉 ${cfg.flag} 再来`);
  if (!fs.existsSync(cfg.option)) throw new Error(`找不到下载配置 option.yml：${cfg.option}`);
  const jobDir = path.join(cfg.outDir, id);
  const optionFile = path.join(cfg.outDir, '_opt', `${id}.yml`);
  makeOptionFile(cfg.option, jobDir, optionFile);
  console.log(`开始下载 ${id} → ${jobDir}`);
  const started = Date.now();
  const result = await runJmcomic({
    exe: cfg.exe,
    id,
    optionFile,
    timeoutMs: cfg.timeoutMs,
    maxLogChars: cfg.maxJobLogChars,
    onLog: cfg.verbose ? (chunk) => process.stdout.write(chunk) : null
  });
  if (!result.ok) {
    const why = explainJmFailure(result) || '下载失败（原因未知）';
    throw new Error(`${why}\n原始输出：${String(result.stdout || result.stderr || '').slice(-800)}`);
  }
  const images = collectImages(jobDir);
  if (!images.length) throw new Error(`下载器说成功了，但目录里没有图片：${jobDir}`);
  console.log(`下载完成：${images.length} 张，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  let pdfPath = '';
  if (wantPdf) {
    pdfPath = path.join(jobDir, `${id}.pdf`);
    const report = await buildComicPdf({
      images: images.map((it) => it.file),
      outPath: pdfPath,
      title: guessAlbumTitle(jobDir, id) || id,
      pythonPath: cfg.pythonPath
    });
    const check = verifyComicPdf({ file: pdfPath, expectPages: images.length });
    console.log(`PDF：${pdfPath}（${human(report.bytes ?? fs.statSync(pdfPath).size)}，引擎 ${report.engine ?? '未知'}，校验 ${check.ok ? `通过（${check.pages} 页）` : `失败（${check.problems.join('；')}）`}）`);
  }
  return { jobDir, images: images.length, pdfPath };
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  if (argv.help) {
    console.log(USAGE);
    return 0;
  }
  const cfg = loadConfig(argv);
  if (argv.check) return (await doCheck(cfg)) ? 0 : 1;
  if (argv.pdfFrom) {
    await doPdfFrom(cfg, argv.pdfFrom, argv.dest);
    return 0;
  }
  if (!argv.id) {
    console.log(USAGE);
    return 2;
  }
  await doDownload(cfg, argv.id, argv.pdf && cfg.sendMode !== 'images');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`出错了：${error?.message ?? error}`);
    process.exit(1);
  }
);

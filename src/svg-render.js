// SVG 渲染：文本模型自己写 SVG，桥接在**服务器上**把它栅格化成图片或短视频。
//
// 为什么放在桥接进程里（而不是本机 DSH / 本地工具）：
//   线上 QQ 羽毛笔跑在阿里云，QQ/B 站两边都只认桥接发的消息；渲染如果依赖操作者的
//   Windows 电脑，电脑一关就失效。这里只依赖桥接进程 + ffmpeg + 一个纯 JS 的
//   SVG 栅格化库（@resvg/resvg-js），整条链路都在服务器上。
//
// 安全边界（与 mcp-snowluma-safe 的「无本地工具」承诺一致）：
//   - SVG 只被 resvg **静态**解析，不执行脚本；含 <script>/<foreignObject>/DOCTYPE/
//     实体声明/on* 事件/外部 http/file/相对引用的一律拒绝（防止把本机文件或内网
//     地址带进渲染，也防止 XML 炸弹）。
//   - 渲染尺寸、帧数、时长、体积都有硬上限；工作目录在系统临时目录内，发完即删。
//   - 只有「图片段 / 视频段」会被送去 QQ，不存在让模型指定任意本地文件外发的入口。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolveFfmpeg } from './voice-core.js';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 找 ffmpeg：显式配置 → 仓库自带的 bin/ffmpeg(.exe) → 环境变量/PATH
 * （线上 C:\qq-bridge\bin\ffmpeg.exe 就是第二种，语音功能也用它）。
 */
function resolveFfmpegForSvg(explicit) {
  if (explicit) return resolveFfmpeg({ ffmpegPath: explicit });
  const bundled = path.join(ROOT, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(bundled)) return resolveFfmpeg({ ffmpegPath: bundled });
  return resolveFfmpeg({});
}

/** 渲染上限：超过就拒绝，而不是把桥接进程的内存/磁盘打满。 */
export const SVG_LIMITS = Object.freeze({
  maxSourceChars: 120_000,
  maxFrames: 60,
  minEdge: 160,
  maxEdge: 1280,
  maxPixels: 2_500_000,
  minSeconds: 1,
  maxSeconds: 12,
  maxFps: 30,
  maxVideoBytes: 12 * 1024 * 1024,
  renderTimeoutMs: 90_000,
});

/** 短视频常用的内置运镜。文本模型只选名字，不需要自己算每一帧。 */
export const SVG_MOTIONS = Object.freeze([
  'zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down',
  'pulse', 'shake', 'float', 'none',
]);

const FONT_CANDIDATES = {
  win32: [
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/msyhbd.ttc',
    'C:/Windows/Fonts/simhei.ttf',
    'C:/Windows/Fonts/simsun.ttc',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/arialbd.ttf',
  ],
  darwin: ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Light.ttc', '/Library/Fonts/Arial.ttf'],
  linux: ['/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'],
};

let resvgModuleCache = null;

/** 动态加载栅格化库：缺依赖时工具仍然注册，但会给模型一句可执行的错误。 */
async function loadResvg() {
  if (resvgModuleCache) return resvgModuleCache;
  try {
    resvgModuleCache = await import('@resvg/resvg-js');
  } catch (error) {
    throw new Error(
      'SVG 渲染器不可用：服务器缺少 @resvg/resvg-js。'
      + '请在 qq-bridge 目录执行 npm install 后重启桥接。'
      + (error?.message ? `（${error.message}）` : '')
    );
  }
  return resvgModuleCache;
}

/** 渲染器是否可用（供工具清单/自检用，不抛错）。 */
export async function svgRendererAvailable() {
  try {
    await loadResvg();
    return true;
  } catch {
    return false;
  }
}

function fontOptions() {
  const files = (FONT_CANDIDATES[process.platform] || []).filter((file) => {
    try { return fs.existsSync(file); } catch { return false; }
  });
  if (!files.length) {
    // 没有已知字体时退回扫描系统字体：慢一些，但至少中英文能画出来。
    return { loadSystemFonts: true };
  }
  return {
    fontFiles: files,
    loadSystemFonts: false,
    // resvg 的字体兜底：SVG 里写 sans-serif / 不写字体时用它。
    defaultFontFamily: process.platform === 'win32' ? 'Microsoft YaHei' : 'sans-serif',
  };
}

// ── SVG 校验 / 尺寸解析 ─────────────────────────────────────────────────────

const FORBIDDEN_SVG = [
  [/<\s*script\b/i, '<script>'],
  [/<\s*foreignObject\b/i, '<foreignObject>'],
  [/<!DOCTYPE/i, 'DOCTYPE 声明'],
  [/<!ENTITY/i, '实体声明'],
  [/\son[a-z]+\s*=/i, 'on* 事件属性'],
];
// 外部资源引用：只允许同文档片段（#id）和位图 data URI。
// 不能只匹配 http/file/相对路径：resvg 会真的按本机绝对路径加载 `<image href="C:/…">`，
// 等于把「模型写 SVG」变成任意本机图片外发通道（实测 path 引用与 data URI 渲染结果一致）。
// 所以改成白名单：href/src 与 CSS url() 的取值必须以 # 开头，或是 data:image 位图；
// 其余（http、//、file、C:/、\\server、相对路径、javascript、data:image/svg+xml）一律拒绝。
const REF_ATTR_RE = /\b(?:xlink:href|href|src)\s*=\s*(["'])([\s\S]*?)\1/gi;
const CSS_URL_RE = /url\s*\(\s*(["']?)([\s\S]*?)\1\s*\)/gi;

function isAllowedLocalRef(value) {
  const ref = String(value ?? '').trim();
  if (!ref) return false;
  if (ref.startsWith('#')) return true;
  // data:image/svg+xml 会再引入一层无法静态校验的 SVG，直接不收。
  return /^data:image\/(?!svg\+xml)/i.test(ref);
}

/**
 * 校验并返回规范化后的 SVG 源码。只做静态 SVG 允许的玩法。
 * @param {unknown} input 模型给的 SVG 字符串
 * @param {{ label?: string }} [options]
 */
export function validateSvgSource(input, { label = 'svg' } = {}) {
  if (typeof input !== 'string') throw new Error(`${label} 必须是 SVG 字符串`);
  const source = input.replace(/^\uFEFF/, '').trim();
  if (!source) throw new Error(`${label} 不能为空`);
  if (source.length > SVG_LIMITS.maxSourceChars) {
    throw new Error(`${label} 太大（${source.length} 字符，上限 ${SVG_LIMITS.maxSourceChars}）`);
  }
  if (!/<svg[\s>]/i.test(source)) throw new Error(`${label} 必须是完整 SVG（缺少 <svg> 根元素）`);
  for (const [re, what] of FORBIDDEN_SVG) {
    if (re.test(source)) throw new Error(`${label} 含不允许的 ${what}：只能用静态图形（形状/路径/渐变/文字）`);
  }
  if (/@import\b/i.test(source)) {
    throw new Error(`${label} 不能引用外部样式（@import）；需要图片请直接用形状和文字画`);
  }
  for (const re of [REF_ATTR_RE, CSS_URL_RE]) {
    for (const match of source.matchAll(re)) {
      if (!isAllowedLocalRef(match[2])) {
        throw new Error(`${label} 不能引用外部图片/字体/文件（http、file、本机绝对路径、相对路径都不行）；需要图片请直接用形状/文字或 data:image 位图`);
      }
    }
  }
  return source;
}

/**
 * 解析 SVG 的 viewBox/宽高，拿到固有比例。
 * 解析不出来时按 1:1 处理（resvg 自己也会按 viewBox 渲染）。
 */
export function inspectSvg(input, { label = 'svg' } = {}) {
  const source = validateSvgSource(input, { label });
  const rootTag = /<svg\b[^>]*>/i.exec(source)?.[0] ?? '';
  const attr = (name) => {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = re.exec(rootTag);
    return m ? String(m[1] ?? m[2] ?? '') : '';
  };
  let width = 0;
  let height = 0;
  const viewBox = attr('viewBox').trim();
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      width = parts[2];
      height = parts[3];
    }
  }
  if (!width || !height) {
    const w = attr('width');
    const h = attr('height');
    // 百分比宽高没有固有尺寸，交给兜底。
    if (w && !w.includes('%')) width = Number.parseFloat(w) || 0;
    if (h && !h.includes('%')) height = Number.parseFloat(h) || 0;
  }
  if (!width || !height) {
    width = 1000;
    height = 1000;
  }
  return { source, intrinsic: { width, height }, aspect: width / height };
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeColor(value, fallback = null) {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  if (/^(?:rgb|hsl)a?\([^)]*\)$/i.test(text)) return text;
  if (/^[a-z]{3,20}$/i.test(text)) return text;
  return fallback;
}

/** ffmpeg 的 pad/背景色：只接受 #rgb/#rrggbb；其他一律回退。 */
function ffmpegColor(value, fallback = '#05080f') {
  const color = normalizeColor(value, fallback);
  if (/^#[0-9a-f]{3}$/i.test(color)) {
    const [r, g, b] = color.slice(1).split('');
    return `0x${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(color)) return `0x${color.slice(1)}`;
  // 命名色/带 alpha 的颜色：视频背景只取兜底，避免 ffmpeg 语法不认。
  return `0x${fallback.slice(1)}`;
}

function fitWithin(intrinsic, boxWidth, boxHeight) {
  const scale = Math.min(boxWidth / intrinsic.width, boxHeight / intrinsic.height);
  let width = Math.max(1, Math.round(intrinsic.width * scale));
  let height = Math.max(1, Math.round(intrinsic.height * scale));
  if (width * height > SVG_LIMITS.maxPixels) {
    const shrink = Math.sqrt(SVG_LIMITS.maxPixels / (width * height));
    width = Math.max(1, Math.round(width * shrink));
    height = Math.max(1, Math.round(height * shrink));
  }
  return { width, height };
}

// ── 图片 ───────────────────────────────────────────────────────────────────

/**
 * 把一张 SVG 渲染成 PNG。
 * @returns {Promise<{ png: Buffer, width: number, height: number }>}
 */
export async function renderSvgPng(input, { label = 'svg', width = 900, height = 900, background = null } = {}) {
  const { Resvg } = await loadResvg();
  const info = inspectSvg(input, { label });
  const boxWidth = clampInt(width, SVG_LIMITS.minEdge, SVG_LIMITS.maxEdge, 900);
  const boxHeight = clampInt(height, SVG_LIMITS.minEdge, SVG_LIMITS.maxEdge, 900);
  const size = fitWithin(info.intrinsic, boxWidth, boxHeight);
  const resvg = new Resvg(info.source, {
    fitTo: { mode: 'width', value: size.width },
    background: normalizeColor(background, undefined),
    font: fontOptions(),
  });
  const rendered = resvg.render();
  const png = rendered.asPng();
  if (!png?.length) throw new Error('SVG 渲染结果为空');
  return { png, width: rendered.width, height: rendered.height };
}

// ── 视频 ───────────────────────────────────────────────────────────────────

function makeWorkDir() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-svg-'));
  return base;
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function videoBox(intrinsicAspect, width, height) {
  const maxW = clampInt(width, 240, SVG_LIMITS.maxEdge, 720);
  const maxH = clampInt(height, 240, SVG_LIMITS.maxEdge, 720);
  const aspect = Number.isFinite(intrinsicAspect) && intrinsicAspect > 0 ? intrinsicAspect : 1;
  let outW;
  let outH;
  if (aspect >= maxW / maxH) {
    outW = maxW;
    outH = Math.round(maxW / aspect);
  } else {
    outH = maxH;
    outW = Math.round(maxH * aspect);
  }
  // H.264 + yuv420p 要求偶数边长。
  outW = Math.max(240, outW - (outW % 2));
  outH = Math.max(240, outH - (outH % 2));
  return { width: outW, height: outH };
}

/** 内置运镜 → zoompan 表达式（on 是输出帧序号，N 是本段总帧数）。 */
function motionExpression(motion, frames) {
  const n = Math.max(2, frames - 1);
  const cx = 'iw/2-(iw/zoom/2)';
  const cy = 'ih/2-(ih/zoom/2)';
  switch (motion) {
    case 'zoom-in': return { z: `min(1+0.28*on/${n},1.28)`, x: cx, y: cy };
    case 'zoom-out': return { z: `max(1.28-0.28*on/${n},1.0)`, x: cx, y: cy };
    case 'pan-left': return { z: '1.18', x: `(iw-iw/zoom)*(1-on/${n})`, y: cy };
    case 'pan-right': return { z: '1.18', x: `(iw-iw/zoom)*(on/${n})`, y: cy };
    case 'pan-up': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*(1-on/${n})` };
    case 'pan-down': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*(on/${n})` };
    case 'pulse': return { z: `1+0.05*sin(2*PI*on/${n})`, x: cx, y: cy };
    case 'shake': return { z: '1.12', x: `${cx}+(iw-iw/zoom)/6*sin(2*PI*on/8)`, y: `${cy}+(ih-ih/zoom)/6*cos(2*PI*on/8)` };
    case 'float': return { z: '1.08', x: cx, y: `${cy}+(ih-ih/zoom)/10*sin(2*PI*on/${n})` };
    case 'none':
    case '':
    case undefined:
      return null;
    default:
      throw new Error(`不支持的运镜 motion=${motion}；可用：${SVG_MOTIONS.join(' / ')}`);
  }
}

async function runFfmpeg(ffmpeg, args, { timeoutMs = SVG_LIMITS.renderTimeoutMs } = {}) {
  try {
    await execFileAsync(ffmpeg, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('找不到 ffmpeg：请在 config.json 里设置 socialV2.voice.ffmpegPath（或 FFMPEG_PATH 环境变量），或把 ffmpeg 放进 PATH');
    }
    const stderr = String(error?.stderr || '').trim().split('\n').slice(-3).join(' ');
    throw new Error(`视频生成失败：${stderr || error?.message || error}`);
  }
}

/**
 * 生成一段短视频（MP4/H.264，静音）。
 *
 * 两种用法：
 *  1) frames：模型给多张 SVG（每帧一张），按 seconds 时长均匀播放（帧数多就是逐帧动画）。
 *  2) svg：模型只给一张 SVG，用内置 motion 做推拉/平移/脉冲等动效。
 *
 * @returns {Promise<{ path: string, cleanup: () => void, width: number, height: number, seconds: number, fps: number, frames: number, motion: string|null, bytes: number }>}
 */
export async function renderSvgVideo({
  svg = null,
  frames = null,
  motion = 'zoom-in',
  seconds = 4,
  fps = 24,
  width = 720,
  height = 720,
  background = '#05080f',
  ffmpegPath = null,
} = {}) {
  const frameList = Array.isArray(frames) ? frames : null;
  const hasFrames = !!frameList && frameList.length > 0;
  if (!hasFrames && (typeof svg !== 'string' || !svg.trim())) {
    throw new Error('视频需要 svg（单张 + 运镜）或 frames（多帧 SVG 数组）');
  }
  if (hasFrames && frameList.length < 2) throw new Error('frames 至少 2 帧；只有一张画面请用 svg + motion');
  if (hasFrames && frameList.length > SVG_LIMITS.maxFrames) {
    throw new Error(`frames 太多（${frameList.length}，上限 ${SVG_LIMITS.maxFrames}）`);
  }
  const duration = clampInt(seconds, SVG_LIMITS.minSeconds, SVG_LIMITS.maxSeconds, 4);
  const outFps = hasFrames
    ? 24
    : clampInt(fps, 12, SVG_LIMITS.maxFps, 24);
  const bg = ffmpegColor(background);
  const ffmpeg = resolveFfmpegForSvg(ffmpegPath || null);

  // 画布尺寸以第一帧的比例为准；后续帧比例不同就居中留边。
  const first = inspectSvg(hasFrames ? frameList[0] : svg, { label: hasFrames ? 'frames[0]' : 'svg' });
  const box = videoBox(first.aspect, width, height);
  const workDir = makeWorkDir();
  const cleanup = () => cleanupDir(workDir);
  const outPath = path.join(workDir, 'out.mp4');

  try {
    if (hasFrames) {
      for (let index = 0; index < frameList.length; index += 1) {
        const rendered = await renderSvgPng(frameList[index], {
          label: `frames[${index}]`,
          width: box.width,
          height: box.height,
          background,
        });
        fs.writeFileSync(path.join(workDir, `frame-${String(index).padStart(4, '0')}.png`), rendered.png);
      }
      const inputRate = Math.max(0.1, frameList.length / duration);
      const filter = [
        `scale=${box.width}:${box.height}:force_original_aspect_ratio=decrease`,
        `pad=${box.width}:${box.height}:(ow-iw)/2:(oh-ih)/2:color=${bg}`,
        'fps=24',
        'format=yuv420p',
      ].join(',');
      await runFfmpeg(ffmpeg, [
        '-y', '-loglevel', 'error',
        '-framerate', String(inputRate),
        '-i', path.join(workDir, 'frame-%04d.png'),
        '-vf', filter,
        '-t', String(duration),
        '-r', '24',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
        outPath,
      ]);
    } else {
      // 运镜要在比输出更大的图上做，推近时不会糊成一团。
      const longEdge = Math.min(1600, Math.max(box.width, box.height) * 2);
      const stillBox = fitWithin(first.intrinsic, longEdge, longEdge);
      const still = await renderSvgPng(svg, {
        width: stillBox.width,
        height: stillBox.height,
        background,
      });
      const stillPath = path.join(workDir, 'still.png');
      fs.writeFileSync(stillPath, still.png);
      const motionName = String(motion || 'none').trim().toLowerCase() || 'none';
      const expr = motionExpression(motionName, outFps * duration);
      const filters = [];
      if (expr) {
        filters.push(
          `zoompan=z='${expr.z}':x='${expr.x}':y='${expr.y}':d=1:s=${box.width}x${box.height}:fps=${outFps}`
        );
      } else {
        filters.push(`scale=${box.width}:${box.height}:force_original_aspect_ratio=decrease`);
        filters.push(`pad=${box.width}:${box.height}:(ow-iw)/2:(oh-ih)/2:color=${bg}`);
        filters.push(`fps=${outFps}`);
      }
      if (duration >= 2) {
        filters.push('fade=t=in:st=0:d=0.35');
        filters.push(`fade=t=out:st=${Math.max(0, duration - 0.35).toFixed(2)}:d=0.35`);
      }
      filters.push('format=yuv420p');
      await runFfmpeg(ffmpeg, [
        '-y', '-loglevel', 'error',
        '-loop', '1', '-i', stillPath,
        '-vf', filters.join(','),
        '-t', String(duration),
        '-r', String(outFps),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
        outPath,
      ]);
    }

    const stat = fs.statSync(outPath);
    if (!stat.size) throw new Error('视频生成失败：输出为空文件');
    if (stat.size > SVG_LIMITS.maxVideoBytes) {
      throw new Error(`视频太大（${(stat.size / 1024 / 1024).toFixed(1)}MB，上限 ${SVG_LIMITS.maxVideoBytes / 1024 / 1024}MB）；把尺寸调小或时长缩短`);
    }
    return {
      path: outPath,
      cleanup,
      width: box.width,
      height: box.height,
      seconds: duration,
      fps: outFps,
      frames: hasFrames ? frameList.length : 0,
      motion: hasFrames ? null : (String(motion || 'none').trim().toLowerCase() || 'none'),
      bytes: stat.size,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

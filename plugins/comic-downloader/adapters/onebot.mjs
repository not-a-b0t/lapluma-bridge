// OneBot 11 适配层：把「/jm 123456」接进任何 OneBot 实现（go-cqhttp / LLOneBot / SnowLuma / NapCat…）。
//
// 设计上只跟你换一个函数：`onebot(action, params)`，它要能把 action 发到你的
// OneBot HTTP/WS 上并返回结果。这样这个适配层不绑任何框架，
// 也不会偷偷用全局变量去发消息。
//
// 用法（任何机器人框架里都长这样）：
//
//   import { handleJmCommand } from './adapters/onebot.mjs';
//   const onebot = (action, params) => fetch(`http://127.0.0.1:3000/${action}`, {
//     method: 'POST',
//     headers: { 'content-type': 'application/json', authorization: 'Bearer 你的token' },
//     body: JSON.stringify(params)
//   }).then((r) => r.json());
//
//   onMessage(async (event) => {
//     const key = event.group_id ? `group:${event.group_id}` : `private:${event.user_id}`;
//     const done = await handleJmCommand({ text: event.raw_message, key, onebot });
//     if (done.handled) return;   // 已经处理完，别再交给大模型
//   });
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JM_DEFAULTS,
  parseJmCommand,
  makeOptionFile,
  collectImages,
  runJmcomic,
  explainJmFailure,
  guessAlbumTitle,
  chunkImagesForVolumes
} from '../src/jmcomic.js';
import { buildComicPdf, verifyComicPdf } from '../src/comic-pdf.js';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadConfig(overrides = {}) {
  let saved = {};
  const file = path.join(PLUGIN_ROOT, 'config.json');
  if (fs.existsSync(file)) {
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  }
  const cfg = { ...JM_DEFAULTS, ...saved, ...overrides };
  for (const key of ['exe', 'option', 'flag', 'outDir', 'pythonPath']) {
    if (typeof cfg[key] === 'string' && cfg[key] && !path.isAbsolute(cfg[key])) cfg[key] = path.resolve(PLUGIN_ROOT, cfg[key]);
  }
  return cfg;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 群里发文字。失败只打日志，不让一次网络抖动把整个任务打断。 */
async function sendText(onebot, key, text) {
  const [kind, id] = String(key).split(':');
  const action = kind === 'group' ? 'send_group_msg' : 'send_private_msg';
  const params = kind === 'group' ? { group_id: Number(id), message: text } : { user_id: Number(id), message: text };
  try { await onebot(action, params); } catch (error) { console.warn('[漫画下载] 发文字失败：', error?.message ?? error); }
}

/** 发文件：群就 upload_group_file，私聊就 upload_private_file。file 支持 file:/// 本地路径。 */
async function sendFile(onebot, key, filePath, name) {
  const [kind, id] = String(key).split(':');
  const toUrl = (p) => 'file:///' + path.resolve(p).replace(/\\/g, '/');
  if (kind === 'group') {
    return onebot('upload_group_file', { group_id: Number(id), file: toUrl(filePath), name: name || path.basename(filePath) });
  }
  return onebot('upload_private_file', { user_id: Number(id), file: toUrl(filePath), name: name || path.basename(filePath) });
}

/**
 * 处理一条消息里的 /jm 指令。
 * @returns {Promise<{handled: boolean, reason?: string}>} handled=false 表示这条消息不归我管，请继续往后传。
 */
export async function handleJmCommand({ text, key, onebot, config = {} }) {
  const cfg = loadConfig(config);
  const parsed = parseJmCommand(text);
  if (!parsed) return { handled: false };
  if (!parsed.id) {
    await sendText(onebot, key, '用法：/jm 本子号，例如 /jm 350234');
    return { handled: true };
  }
  // 用 === false 判断：老配置里没有 enabled 字段，缺省要当成「开」。
  if (cfg.enabled === false) {
    await sendText(onebot, key, '漫画下载现在是关的（config.json 的 enabled）');
    return { handled: true };
  }
  if (fs.existsSync(cfg.flag)) {
    await sendText(onebot, key, '漫画下载被停用了（删掉 .disabled 才能用）');
    return { handled: true };
  }

  const id = parsed.id;
  const jobDir = path.join(cfg.outDir, id);
  const optionFile = path.join(cfg.outDir, '_opt', `${id}.yml`);
  try {
    makeOptionFile(cfg.option, jobDir, optionFile);
  } catch (error) {
    await sendText(onebot, key, `下载配置不对：${error.message}`);
    return { handled: true };
  }

  await sendText(onebot, key, `收到，开始下 ${id}`);
  const result = await runJmcomic({
    exe: cfg.exe,
    id,
    optionFile,
    timeoutMs: cfg.timeoutMs,
    maxLogChars: cfg.maxJobLogChars
  });
  if (!result.ok) {
    await sendText(onebot, key, `下载失败：${explainJmFailure(result) || '原因未知'}`);
    return { handled: true };
  }
  const images = collectImages(jobDir);
  if (!images.length) {
    await sendText(onebot, key, '下载器说成功了，但目录里没有图片');
    return { handled: true };
  }

  // pdf 模式：拼成一个文件发群文件，比刷几十张图稳，也不容易被风控。
  // 超过单卷上限时按章节/大小拆成多卷，保证发全。
  if (cfg.sendMode !== 'images') {
    const pdfPath = path.join(jobDir, `${id}.pdf`);
    try {
      await buildComicPdf({
        images: images.map((it) => it.file),
        outPath: pdfPath,
        title: guessAlbumTitle(jobDir, id) || id,
        pythonPath: cfg.pythonPath
      });
      const check = verifyComicPdf({ file: pdfPath, expectPages: images.length });
      const size = fs.statSync(pdfPath).size;
      if (check.ok && size <= cfg.maxPdfBytes) {
        await sleep(300);
        await sendFile(onebot, key, pdfPath, `${id}.pdf`);
        await sendText(onebot, key, `下好了：${images.length} 页，PDF ${(size / 1024 / 1024).toFixed(2)}MB`);
        return { handled: true };
      }
      if (check.ok && size > cfg.maxPdfBytes) {
        // 太大：分卷
        console.info(`[漫画下载] ${size} 字节超过上限 ${cfg.maxPdfBytes}，改分卷发送`);
        try { fs.unlinkSync(pdfPath); } catch {}
        const volumes = chunkImagesForVolumes(images, Math.floor(cfg.maxPdfBytes * 0.9));
        if (!volumes.length) throw new Error('分卷失败：没有可发的图片');
        for (let i = 0; i < volumes.length; i += 1) {
          const volPath = path.join(jobDir, `${id}-part${i + 1}.pdf`);
          await buildComicPdf({
            images: volumes[i].map((it) => it.file),
            outPath: volPath,
            title: `${guessAlbumTitle(jobDir, id) || id} 第${i + 1}卷`,
            pythonPath: cfg.pythonPath
          });
          const volCheck = verifyComicPdf({ file: volPath, expectPages: volumes[i].length });
          if (!volCheck.ok) throw new Error(`第 ${i + 1} 卷 PDF 校验失败`);
          const volSize = fs.statSync(volPath).size;
          await sleep(500);
          await sendFile(onebot, key, volPath, `${id}-part${i + 1}.pdf`);
          await sendText(onebot, key, `第 ${i + 1}/${volumes.length} 卷：${volumes[i].length} 页，${(volSize / 1024 / 1024).toFixed(2)}MB`);
          await sleep(800);
        }
        await sendText(onebot, key, `下好了：共 ${images.length} 页，分 ${volumes.length} 卷发送`);
        return { handled: true };
      }
    } catch (error) {
      console.warn('[漫画下载] 拼 PDF 失败，改发图片：', error?.message ?? error);
    }
  }

  // 图片模式（或 PDF 出问题）：一条消息带几张，别刷屏。
  const per = Math.max(1, Number(cfg.imagesPerMessage) || 3);
  const limit = Math.min(images.length, Math.max(1, Number(cfg.maxImages) || 20));
  for (let i = 0; i < limit; i += per) {
    const slice = images.slice(i, i + per);
    const message = slice.map((it) => ({
      type: 'image',
      data: { file: 'base64://' + fs.readFileSync(it.file).toString('base64') }
    }));
    const [kind, gid] = String(key).split(':');
    const action = kind === 'group' ? 'send_group_msg' : 'send_private_msg';
    const params = kind === 'group' ? { group_id: Number(gid), message } : { user_id: Number(gid), message };
    try { await onebot(action, params); } catch (error) { console.warn('[漫画下载] 发图失败：', error?.message ?? error); }
    await sleep(800);
  }
  await sendText(onebot, key, `下好了：共 ${images.length} 页，发了 ${limit} 张`);
  return { handled: true };
}

export default { handleJmCommand };

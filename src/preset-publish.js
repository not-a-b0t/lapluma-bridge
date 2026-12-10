import fs from 'node:fs';
import path from 'node:path';
import { PRESETS, patchFileFor, renderPatch } from '../scripts/build-agent-preset-patches.mjs';

function checkedPatch(name) {
  if (!PRESETS.includes(name)) throw new Error('未知仿真预设');
  return patchFileFor(name);
}

export function presetInstallStatus(name, dshHome, profile = 'web') {
  const patch = checkedPatch(name);
  // setup-dsh 的两级 junction 指向同一产物。独立副本只提示，不猜测或覆盖 profile。
  const installed = /^[\w.-]+$/.test(profile) && !['.', '..'].includes(profile)
    ? path.join(dshHome, 'profiles', profile, 'node_modules', 'qq-agent-presets', 'presets', path.basename(patch)) : null;
  let linked = false;
  try { linked = !!installed && path.relative(fs.realpathSync(patch), fs.realpathSync(installed)) === ''; } catch {}
  let generated = false;
  try { generated = fs.readFileSync(patch, 'utf8') === renderPatch(name); } catch {}
  return { installed: linked, generated, synced: linked && generated };
}

export function publishPresetPrompt({ name, source, nextText, backup, write }) {
  const patch = checkedPatch(name);
  const artifact = renderPatch(name, { sourceText: nextText }); // 全部校验在第一次写入前完成。
  const previous = fs.readFileSync(source, 'utf8');
  let oldPatch;
  try { oldPatch = fs.readFileSync(patch, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous === nextText && oldPatch === artifact) return { changed: false };
  if (previous !== nextText) {
    backup();
    write(source, nextText);
  }
  try {
    if (oldPatch !== artifact) write(patch, artifact);
  } catch (error) {
    if (previous !== nextText) {
      try { write(source, previous); }
      catch (rollbackError) { throw new AggregateError([error, rollbackError], '预设生成失败，源文件回滚也失败，请检查备份'); }
    }
    throw error;
  }
  return { changed: true };
}

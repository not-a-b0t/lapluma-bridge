// 调酒知识库 RAG MCP server（stdio）。由 DSH 的 MCP 客户端 spawn，只服务 QQ 仿真会话。
//
// 安全设计（与 qq-tool-restrict 的边界配套）：
// - **只读**：只有检索类工具，没有写入/删除/导入；KB 文件在进程启动时读一次，运行期不再碰磁盘写。
// - **完全离线**：检索不发起任何网络请求（语料已在 build-cocktail-kb.mjs 阶段落地）。
//   这样群友问什么都不会被原样发给第三方 API —— 和 web-search-safe 的设计取向一致。
// - **不泄漏内部路径**：报错信息统一收敛成固定文案，绝不回传 KB 路径/堆栈。
// - **输出受控**：默认只回 3 条、字段裁剪（见 CocktailKB.present），必要时才由调用方放大。
// - **参数清洗**：query 去 CQ 码/控制字符、截断长度；limit 夹在 1..8。
//
// 工具命名以 `cocktail_` 开头；同时带上 DSH MCP client 自动加的 `mcp__cocktail-rag__` 前缀，
// qq-tool-restrict 的白名单按前缀放行（见 SAFE_PREFIXES）。
import path from 'node:path';
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadKB } from './cocktail-kb.js';

/**
 * 项目根目录。不能用 import.meta.url（离线测试会在 vm 里执行本文件），
 * 与 mcp-web-search-safe.js 保持同一套约定：DSH 以 `node <本文件绝对路径>` 启动，argv[1] 即本文件。
 */
function projectRoot() {
  try {
    const entry = String(process.argv[1] ?? '');
    if (entry) {
      const dir = path.dirname(path.resolve(entry));
      if (path.basename(dir) === 'src') return path.dirname(dir);
    }
  } catch {}
  return process.cwd();
}

const KB_PATH = path.join(projectRoot(), 'data', 'cocktail-kb.json');

let kb = null;
let kbError = null;
try {
  kb = loadKB(KB_PATH);
} catch (error) {
  kbError = error;
}

// 未加载成功时，工具仍然注册（否则 DSH 的 schema 里看不到），但每次调用都返回明确错误，
// 让模型知道“知识库没准备好”，而不是编造配方。
function ensureKB() {
  if (kb) return null;
  return { content: [{ type: 'text', text: '调酒知识库未加载成功，暂时无法检索；请如实说明，不要凭印象编造配方。' }], isError: true };
}

function sanitizeQuery(query) {
  return String(query ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function clampLimit(limit) {
  const n = Number(limit);
  if (!Number.isFinite(n)) return 3;
  return Math.min(8, Math.max(1, Math.trunc(n)));
}

/** 统一渲染：紧凑文本，不用 JSON（JSON 的括号引号对模型是纯开销，对 token 更贵）。 */
function renderSearch(result) {
  if (!result.results.length) {
    return '没有查到匹配的鸡尾酒。可以换个说法（酒名 / 基酒 / 配料 / 口味），或直接说没有这杯。';
  }
  const lines = [];
  for (const [i, d] of result.results.entries()) {
    const head = [d.name + (d.zh ? `（${d.zh}）` : ''), d.glass, d.alcoholic].filter(Boolean).join(' · ');
    lines.push(`${i + 1}. ${head}`);
    lines.push(`   配料：${d.ingredients.join('、')}`);
    if (d.method) lines.push(`   做法：${d.method}`);
  }
  return lines.join('\n');
}

const server = new McpServer({ name: 'cocktail-rag', version: '1.0.0' });

server.tool(
  'cocktail_search',
  '【调酒知识库】按酒名/基酒/配料/口味检索鸡尾酒配方（离线本地库，623 杯）。返回配方、杯型、做法。中英文都可查询（玛格丽特 / margarita / 用金酒能调什么 / 适合夏天的清爽的）。只在聊到调酒、鸡尾酒、酒单、配方、口味推荐时使用。',
  {
    query: z.string().describe('检索词：酒名（中/英）、基酒、配料、口味或场景，例如「内格罗尼」「用朗姆和菠萝汁」「无酒精的清爽的」'),
    limit: z.number().optional().describe('返回条数，默认 3，最多 8'),
  },
  async ({ query, limit }) => {
    const missing = ensureKB();
    if (missing) return missing;
    const clean = sanitizeQuery(query);
    if (!clean) {
      return { content: [{ type: 'text', text: '查询为空，已拒绝。' }], isError: true };
    }
    try {
      const result = kb.search(clean, { limit: clampLimit(limit) });
      return { content: [{ type: 'text', text: renderSearch(result) }] };
    } catch {
      // 不把内部异常（可能含路径）回传给模型
      return { content: [{ type: 'text', text: '检索失败，请稍后再试或换个说法。' }], isError: true };
    }
  }
);

server.tool(
  'cocktail_by_ingredient',
  '【调酒知识库】手头有哪些材料，能调什么鸡尾酒。传配料列表（中英文都行），返回最匹配的几杯。适合「我有金酒和柠檬能做什么」这类问题。',
  {
    ingredients: z.array(z.string()).describe('现有配料，例如 ["gin","lime","sugar"] 或 ["金酒","青柠"]'),
    limit: z.number().optional().describe('返回条数，默认 3，最多 8'),
  },
  async ({ ingredients, limit }) => {
    const missing = ensureKB();
    if (missing) return missing;
    const list = (Array.isArray(ingredients) ? ingredients : [])
      .map((x) => sanitizeQuery(x))
      .filter(Boolean)
      .slice(0, 6);
    if (!list.length) {
      return { content: [{ type: 'text', text: '配料列表为空，已拒绝。' }], isError: true };
    }
    try {
      // 先问 KB 要一个尽量大的候选池，再按“命中了几种指定配料”排序。
      // 早先的实现是每个配料各查一次、只按名字求交，结果只剩一条几乎无关的
      // "Absolut limousine"（金酒+青柠），把真正的 Gimlet/Mojito 全丢了。
      const pool = new Map();
      for (const one of list) {
        const r = kb.search(one, { limit: 12 });
        for (const d of r.results) pool.set(d.name, d);
      }
      const want = list.map((s) => s.toLowerCase());
      // 中文配料要展开成英文再比对：KB 的配料字段是英文（Gin / Lime juice），
      // 拿 "金酒" 直接 includes 永远命中 0，排序会全塌成字母序。
      const expandOne = (s) => {
        const out = new Set([s.toLowerCase()]);
        try { for (const en of kb.zhIndex?.get(s) ?? []) out.add(String(en).toLowerCase()); } catch {}
        return [...out];
      };
      const variants = want.map(expandOne);
      const scoreOf = (d) => {
        const text = `${d.name} ${(d.ingredients ?? []).join(' ')}`.toLowerCase();
        return variants.reduce((acc, vs) => acc + (vs.some((v) => v && text.includes(v)) ? 1 : 0), 0);
      };
      const ranked = [...pool.values()]
        .map((d) => ({ d, hits: scoreOf(d) }))
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits || a.d.name.localeCompare(b.d.name))
        .slice(0, clampLimit(limit));
      if (!ranked.length) {
        return { content: [{ type: 'text', text: '用这些配料没查到合适的鸡尾酒。' }] };
      }
      return { content: [{ type: 'text', text: renderSearch({ results: ranked.map((x) => x.d) }) }] };
    } catch {
      return { content: [{ type: 'text', text: '检索失败，请稍后再试或换个说法。' }], isError: true };
    }
  }
);

server.tool(
  'cocktail_stats',
  '【调酒知识库】返回知识库规模（多少杯酒、多少种配料）。只在被问到“你会哪些酒/库有多大”时用，日常问答不需要。',
  {},
  async () => {
    const missing = ensureKB();
    if (missing) return missing;
    const c = kb.kb.counts ?? {};
    return {
      content: [{
        type: 'text',
        text: `调酒知识库：${c.drinks ?? '?'} 杯鸡尾酒、${c.ingredients ?? '?'} 种配料（离线本地库）。`,
      }],
    };
  }
);

await server.connect(new StdioServerTransport());

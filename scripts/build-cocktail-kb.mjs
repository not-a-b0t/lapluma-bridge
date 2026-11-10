#!/usr/bin/env node
// build-cocktail-kb.mjs — 采集调酒知识库（TheCocktailDB，公开数据）并生成本地 KB。
//
// 产物：data/cocktail-kb.json
//   { version, generatedAt, source, drinks: [...], ingredients: [...] }
//
// 为什么要落地而不是运行时查 API：
//   1) QQ 会话里的检索必须在**离线、确定性**的前提下工作（群聊不能因为外网抖动而查不到配方，
//      也不能把群友问的话原样发给第三方 API）；
//   2) 采集一次可以预先清洗（去重、规整度量、抽出「配料 → 鸡尾酒」反向索引），检索质量远高于
//      每次现场解析 API 响应；
//   3) 体积可控（~430 杯），MCP 进程启动时直接读 JSON，毫秒级。
//
// 用法：node scripts/build-cocktail-kb.mjs [--out data/cocktail-kb.json] [--quiet]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const QUIET = argv.includes('--quiet');
const outIdx = argv.indexOf('--out');
const OUT = path.resolve(ROOT, outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : 'data/cocktail-kb.json');
const log = (...a) => { if (!QUIET) console.log('[cocktail-kb]', ...a); };

// 用 v2 的公开测试 key：v1 的 `search.php?f=<字母>` 每个字母硬截断到 25 条
// （实测 a/b/g/m/z… 全是 25），于是 Bloody Mary / Cosmopolitan 这类大众酒直接缺档。
// v2 的同一接口不截断，26 次请求拿到 622 杯；再叠加一批经典酒名搜索，把字母表外的也捞回来。
const API = 'https://www.thecocktaildb.com/api/json/v2/9973533';
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');

// 经典/高频酒名：字母表 feed 未必覆盖（v2 也有自己的截断），逐个点名补。
const CLASSIC_NAMES = [
  'Bloody Mary', 'Cosmopolitan', 'Negroni', 'Margarita', 'Mojito', 'Old Fashioned', 'Whiskey Sour',
  'Manhattan', 'Martini', 'Dry Martini', 'Vodka Martini', 'Daiquiri', 'Long Island Iced Tea',
  'Pina Colada', 'Mai Tai', 'Aperol Spritz', 'Espresso Martini', 'Zombie', 'French 75', 'Americano',
  'Boulevardier', 'Sazerac', 'Vieux Carre', 'Paper Plane', 'Penicillin', 'Corpse Reviver', 'Aviation',
  'Last Word', 'Sidecar', 'Gimlet', 'Paloma', 'Caipirinha', 'White Russian', 'Black Russian',
  'Hurricane', "Dark 'n' Stormy", 'Dark and Stormy', 'Tom Collins', 'Gin Fizz', 'Ramos Gin Fizz',
  'Clover Club', 'Sea Breeze', 'Bay Breeze', 'Moscow Mule', 'Mint Julep', 'Sangria', 'Bellini',
  'Mimosa', 'Kir Royale', 'Blue Lagoon', 'Midori Sour', 'Long Beach Iced Tea', 'Pornstar Martini',
  'Tommy\'s Margarita', 'Screwdriver', 'Tequila Sunrise', 'Harvey Wallbanger', 'Godfather',
  'Grasshopper', 'Rusty Nail', 'Bramble', 'Seabreeze', 'Gin Tonic', 'Gin and Tonic', 'Cuba Libre',
  'Mudslide', 'Irish Coffee', 'Alexander', 'Brandy Alexander', 'Pisco Sour', 'Sazerac Cocktail',
];

async function getJson(url, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      lastErr = error;
      if (i < tries) await new Promise((r) => setTimeout(r, 400 * i));
    }
  }
  throw lastErr;
}

// ── 清洗 ────────────────────────────────────────────────────────────────────
const NUL = /[\u0000-\u001f\u007f]/g;

function cleanText(value) {
  if (value == null) return '';
  return String(value).replace(NUL, ' ').replace(/\s+/g, ' ').trim();
}

/** 索引 1..15 的配料/计量对，丢掉空配料。 */
function collectIngredients(raw) {
  const out = [];
  for (let i = 1; i <= 15; i++) {
    const name = cleanText(raw[`strIngredient${i}`]);
    if (!name) continue;
    const measure = cleanText(raw[`strMeasure${i}`]);
    out.push({ name, measure });
  }
  return out;
}

/** 把配料名规整成可检索的实体键：小写、去标点/多余空格。 */
function ingredientKey(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function pickDrink(raw) {
  const ingredients = collectIngredients(raw);
  if (!ingredients.length) return null;
  const name = cleanText(raw.strDrink);
  if (!name) return null;
  return {
    id: String(raw.idDrink ?? ''),
    name,
    category: cleanText(raw.strCategory),
    alcoholic: cleanText(raw.strAlcoholic),
    glass: cleanText(raw.strGlass),
    instructions: cleanText(raw.strInstructions),
    tags: cleanText(raw.strTags).split(',').map((t) => t.trim()).filter(Boolean),
    ingredients,
    garnish: cleanText(raw.strGlass) && /garnish/i.test(cleanText(raw.strInstructions)) ? '见做法' : '',
    iba: cleanText(raw.strIBA),
    thumb: cleanText(raw.strDrinkThumb),
  };
}

// ── 中文别名词表 ────────────────────────────────────────────────────────────
// 群聊里问鸡尾酒多半用中文（“金汤力怎么调”“玛格丽特配方”），而 KB 的正文是英文。
// 这里给「常见酒名 / 基酒 / 技法 / 杯型」建立中→英别名，检索时先把中文查询映射成英文词，
// 再走 BM25 —— 比维护一份完整中英平行语料便宜得多，也足够覆盖高频问法。
const ZH_ALIASES = {
  鸡尾酒: ['cocktail', 'cocktails'],
  金汤力: ['gin tonic', 'gin and tonic'],
  汤力水: ['tonic water', 'tonic'],
  苏打水: ['soda water', 'club soda', 'soda'],
  气泡水: ['sparkling water', 'soda water'],
  可乐: ['coca cola', 'cola', 'coke'],
  姜汁汽水: ['ginger ale', 'ginger beer'],
  玛格丽特: ['margarita'],
  莫吉托: ['mojito'],
  血腥玛丽: ['bloody mary'],
  长岛冰茶: ['long island iced tea', 'long island tea'],
  曼哈顿: ['manhattan'],
  马天尼: ['martini'],
  干马天尼: ['dry martini'],
  古典: ['old fashioned', 'old-fashioned'],
  内格罗尼: ['negroni'],
  大都会: ['cosmopolitan'],
  莫希托: ['mojito'],
  椰林飘香: ['pina colada'],
  僵尸: ['zombie'],
  边车: ['sidecar'],
  威士忌酸: ['whiskey sour', 'whisky sour'],
  白俄罗斯: ['white russian'],
  黑俄罗斯: ['black russian'],
  螺丝刀: ['screwdriver'],
  大都会: ['cosmopolitan'],
  喔架: ['screwdriver'],
  基酒: ['base spirit'],
  金酒: ['gin'],
  琴酒: ['gin'],
  伏特加: ['vodka'],
  朗姆: ['rum'],
  白朗姆: ['light rum', 'white rum'],
  黑朗姆: ['dark rum'],
  龙舌兰: ['tequila'],
  威士忌: ['whiskey', 'whisky', 'bourbon', 'scotch'],
  波本: ['bourbon'],
  苏格兰威士忌: ['scotch'],
  白兰地: ['brandy', 'cognac'],
  干邑: ['cognac'],
  利口酒: ['liqueur'],
  苦精: ['bitters'],
  苦艾酒: ['absinthe'],
  味美思: ['vermouth'],
  干味美思: ['dry vermouth'],
  甜味美思: ['sweet vermouth'],
  君度: ['cointreau', 'triple sec'],
  橙皮酒: ['triple sec', 'orange liqueur'],
  糖浆: ['syrup', 'simple syrup'],
  简单糖浆: ['simple syrup'],
  柠檬汁: ['lemon juice'],
  青柠汁: ['lime juice', 'lime'],
  柠檬: ['lemon'],
  青柠: ['lime'],
  橙汁: ['orange juice'],
  菠萝汁: ['pineapple juice'],
  蔓越莓汁: ['cranberry juice'],
  番茄汁: ['tomato juice'],
  奶油: ['cream'],
  牛奶: ['milk'],
  椰奶: ['coconut milk', 'coconut cream'],
  咖啡: ['coffee', 'espresso'],
  浓缩咖啡: ['espresso'],
  蛋清: ['egg white'],
  摇和: ['shake', 'shaken'],
  搅拌: ['stir', 'stirred'],
  直调: ['build', 'built'],
  加冰: ['on the rocks', 'over ice'],
  无酒精: ['non alcoholic', 'mocktail', 'virgin'],
  低度: ['low alcohol'],
  冰沙: ['frozen', 'blended'],
  高球杯: ['highball glass', 'highball'],
  马天尼杯: ['cocktail glass', 'martini glass'],
  古典杯: ['old-fashioned glass'],
  可林杯: ['collins glass'],
  铜杯: ['copper mug'],
  推荐: ['recommend', 'popular'],
  度数: ['proof', 'alcohol'],
  配方: ['recipe', 'ingredients'],
  做法: ['instructions', 'method'],
  好喝: ['tasty'],
  甜: ['sweet'],
  酸: ['sour'],
  苦: ['bitter'],
  辛辣: ['spicy'],
  清爽: ['refreshing'],
  烈: ['strong'],
};

// 反向：英文配料名 → 中文名，用于展示（没有的就显示英文）。
const EN_TO_ZH_INGREDIENT = {};
for (const [zh, ens] of Object.entries(ZH_ALIASES)) {
  for (const en of ens) {
    const key = ingredientKey(en);
    if (key && !EN_TO_ZH_INGREDIENT[key]) EN_TO_ZH_INGREDIENT[key] = zh;
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  const byId = new Map();
  const add = (raw) => {
    const drink = pickDrink(raw);
    if (drink) byId.set(drink.id, drink);
  };

  log('抓取鸡尾酒（按首字母，v2 全量）…');
  for (const letter of LETTERS) {
    let list;
    try {
      list = await getJson(`${API}/search.php?f=${letter}`);
    } catch (error) {
      log(`  ${letter} 失败：${error?.message ?? error}`);
      continue;
    }
    for (const raw of list?.drinks ?? []) add(raw);
  }
  log(`字母表去重后 ${byId.size} 杯`);

  log('补抓经典酒名…');
  let added = 0;
  for (const name of CLASSIC_NAMES) {
    let res;
    try {
      res = await getJson(`${API}/search.php?s=${encodeURIComponent(name)}`);
    } catch {
      continue;
    }
    for (const raw of res?.drinks ?? []) {
      const before = byId.size;
      add(raw);
      if (byId.size > before) added += 1;
    }
  }
  log(`经典名补抓新增 ${added} 杯，合计 ${byId.size} 杯`);

  // 反向索引：配料 → 鸡尾酒名（用规整键，避免 “Gin”/“gin” 分裂）
  const ingredientIndex = new Map();
  for (const drink of byId.values()) {
    for (const ing of drink.ingredients) {
      const key = ingredientKey(ing.name);
      if (!key) continue;
      if (!ingredientIndex.has(key)) ingredientIndex.set(key, { key, display: ing.name, drinks: [] });
      const entry = ingredientIndex.get(key);
      if (!entry.drinks.includes(drink.name)) entry.drinks.push(drink.name);
    }
  }

  const ingredients = [...ingredientIndex.values()]
    .map((e) => ({ key: e.key, name: EN_TO_ZH_INGREDIENT[e.key] ? `${EN_TO_ZH_INGREDIENT[e.key]} / ${e.display}` : e.display, drinks: e.drinks.slice(0, 40) }))
    .sort((a, b) => b.drinks.length - a.drinks.length || a.key.localeCompare(b.key));

  const drinks = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));

  const kb = {
    version: 1,
    generatedAt: new Date().toISOString(),
    source: 'TheCocktailDB (https://www.thecocktaildb.com) — public API, free for non-commercial use',
    counts: { drinks: drinks.length, ingredients: ingredients.length },
    aliases: { zh: ZH_ALIASES },
    drinks,
    ingredients,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(kb), 'utf8');
  fs.renameSync(tmp, OUT);
  const size = fs.statSync(OUT).size;
  log(`写入 ${OUT}（${(size / 1024).toFixed(0)} KB，${drinks.length} 杯 / ${ingredients.length} 种配料）`);
  return 0;
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('[cocktail-kb] 失败：', error?.message ?? error);
  process.exit(1);
});

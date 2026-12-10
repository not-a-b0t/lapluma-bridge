// 快速通道：她手上还没做完的事（2026-11-18）
//
// 为什么要有这个：
// 1000 条模拟里「怎么了」出现 23 次、主动起话头只有个位数 —— 根子不是措辞，
// 是她**没有一件自己的事**，所以每轮只能处理对面。r_rpg.md 把这条叫
// Character Wants That Center the User：「用户是她生活里的麻烦，不是中心」。
// MagVar 的「角色有自己的生活」给了可操作的形式：不给宽泛指令，给**具体日程**，
// 带地点和行为两要素，且日程本身是可以被覆盖的状态。
//
// 这里不做成指令，做成**状态**：一天分四段，每段抽一两件事挂着，
// 做完了打勾，第二天换新的。她提不提都行，但提的时候有东西可提。

import fs from 'node:fs';
import path from 'node:path';

const SLOTS = [
  { id: 'morning', from: 5, to: 11 },
  { id: 'afternoon', from: 11, to: 17 },
  { id: 'evening', from: 17, to: 23 },
  { id: 'night', from: 23, to: 29 }, // 跨零点，按 23~次日 5 算
];

// 每一条都贴着已经确定的东西：她是「再来一杯」的调酒师（多索雷斯人，黎博利），
// 家里有爸爸和哥哥。镰刀是外勤带的东西，不算日常。不往里塞没根据的设定。
const POOL = {
  morning: [
    '昨晚熬的那锅糖浆罐还没刷',
    '酒单上两款卖完了，报给店长',
    '围裙的带子松了，得缝一下',
    '去后勤领柠檬，昨天那批用完了',
    '试昨天想到的那个配方，还差一步',
    '吧台后面那排瓶子按产地重码一遍',
    '把糖浆熬上，凉了晚上就能用',
    '耳羽掉得有点多，要顺一顺',
    '去食堂看看今天有什么',
    '值班表换了，今晚还是我',
    '把调酒指南翻出来对一遍',
    '窗户没擦，光进来是灰的',
  ],
  afternoon: [
    '试新配方，第三版还差一点',
    '把酒按产地重新码一遍',
    '午睡起来，天已经暗了一半',
    '给酒单想两款适合天冷的',
    '柜台上的便签写着一件事，还没办',
    '甲板上坐了会儿，风大',
    '找后勤问那批货到没到',
    '柜子最里面那瓶没标签的，还没弄清是什么',
    '把吧台那排杯子对着灯照了一遍，有两只有印子',
    '上工前眯了一会儿，睡得浅',
    '耳朵里还有点嗡嗡的',
    '给博士留的位置还是那个',
  ],
  evening: [
    '开场，先把灯调暗一点',
    '新学的那款还没练熟',
    '冰块不够，去后头拿',
    '把新调的那杯端出去试试',
    '角落里那位坐了很久，杯子没动',
    '吧台那把空椅子，今晚一直空着',
    '冰化得比平时快',
    '嘴里还留着一点苦味',
    '把椅子翻上去，台面再抹一遍',
    '今晚人多，站着忙了两个钟头',
  ],
  night: [
    '换班了，把围裙摘了',
    '围裙叠好放柜子里',
    '剩的酒倒回瓶子，封好',
    '一个人坐了一会儿',
    '灯关一半，留一盏',
    '回宿舍路上走廊灯坏了，绕了一段',
    '洗完澡，头发还湿着',
    '明天早班，得早点睡',
  ],
};

function slotOf(date = new Date()) {
  const h = date.getHours();
  const hh = h < 5 ? h + 24 : h;
  for (const s of SLOTS) if (hh >= s.from && hh < s.to) return s.id;
  return 'evening';
}

function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

function pickOne(pool, seedStr) {
  // 用日期+时段做种子，同一天同一时段抽到的固定，不会每句话都变。
  // 只给一条：实测给两条时模型会挑一条反复念。（2026-11-18）
  let h = 0;
  for (const ch of seedStr) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return [pool[h % pool.length]];
}

/**
 * 读当日议程；没有就按时段新建。
 * @param {string} stateDir  state 目录
 * @param {Date} [now]
 * @returns {{date:string, slot:string, items:Array<{text:string,done:boolean}>, pool:string[]}}
 */
export function getAgenda(stateDir, now = new Date()) {
  const file = path.join(stateDir, 'agenda.json');
  const today = dayKey(now);
  const slot = slotOf(now);
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = null; }
  if (!data || data.date !== today) data = { date: today, slots: {} };
  if (!data.slots) data.slots = {};
  if (!data.slots[slot]) {
    const pool = POOL[slot] || POOL.evening;
    data.slots[slot] = {
      items: pickOne(pool, today + slot).map((text) => ({ text, done: false })),
    };
    try { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); } catch { /* 写不了就当没存 */ }
  }
  return { date: today, slot, items: data.slots[slot].items || [], pool: POOL[slot] || POOL.evening };
}

/**
 * 拼成一句给 prompt 用的话。没有未完成的事就返回空串（不注入空话）。
 */
export function agendaLine(stateDir, now = new Date()) {
  let ag;
  try { ag = getAgenda(stateDir, now); } catch { return ''; }
  const left = (ag.items || []).filter((x) => x && !x.done).map((x) => String(x.text || '').trim()).filter(Boolean);
  if (!left.length) return '';
  return '此刻手边的事：' + left.join('；') + '。这是背景，不用提。';
}

/** 把某件事标成做完（比如她自己说了「刚擦完」）。 */
export function markAgendaDone(stateDir, keyword, now = new Date()) {
  const file = path.join(stateDir, 'agenda.json');
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  const slot = slotOf(now);
  const bucket = data && data.slots && data.slots[slot];
  if (!bucket || !Array.isArray(bucket.items)) return false;
  const k = String(keyword || '').trim();
  if (!k) return false;
  let hit = false;
  for (const it of bucket.items) {
    if (it && !it.done && String(it.text || '').includes(k)) { it.done = true; hit = true; }
  }
  if (hit) { try { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); } catch { /* ignore */ } }
  return hit;
}

export { POOL, SLOTS };

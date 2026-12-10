// 只规划文本气泡：返回 1~2 条，不读会话、不发送。
// 2026-11-26：模型自己换行时优先按行分条；拆不动就压平成一句，绝不再把换行原样发出去。
const CLEAN = (x) => String(x || "").replace(/^[\s，,。！？!?…]+|[\s，,。！？!?…]+$/gu, "");
const NOISE = /[^\u4e00-\u9fa5A-Za-z0-9]/g;
const lenOf = (s) => [...String(s || "").replace(NOISE, "")].length;
const ACK = /^(?:好[哦的啊呀]?|行[啊吧]?|可以|没问题|收到|知道了)$/u;
const ASK = /(?:吗|么|没|没有|呢|来着)$|(?:还是|要不要|能不能|哪[个种里天]|怎么|多少|几[点号时天个]|什么|啥)/u;
const FRAG = /(?:因为|如果|但是|我以为|我的意思是|我想说|要不是)$/u;
const CONT = /^(?:也|就|才|所以|不然|但|不过|而且|还|再|今晚)/;
const NEWSUBJ = /^(?:你|我|咱们|剩下|钱|甲板上|猫那个|冰块|椅子|表|那(?!么|样))/;
const ENDP = /[，,。！？!?…；;：:~～]$/;

// 把多行压成一句：段尾没有标点就补一个逗号，避免粘成一句读不通的话。
function flattenLines(lines) {
  let s = "";
  for (const x of lines) {
    const p = String(x || "").trim();
    if (!p) continue;
    if (s && !ENDP.test(s)) s += "，";
    s += p;
  }
  return s;
}

// 两种「正证据」：短应答接新问题、回声一个词后跟解释。
function approvePairV2(left, right, prev = "") {
  const a = CLEAN(left);
  const b = CLEAN(right);
  if (!a || !b || a === b || FRAG.test(a)) return false;
  if (ACK.test(a) && lenOf(b) >= 4 && ASK.test(b)) return true;
  const term = a.replace(/^(?:欸|诶|嗯)[，,\s]*/u, "");
  if (/^[\p{L}\p{N}]{2,12}$/u.test(term) && String(prev || "").includes(term)) {
    if (/^是.{2,}的意思吗$/u.test(b) || /^.{2,}的那种吗$/u.test(b)) return true;
  }
  return false;
}

function segsOf(t) {
  const out = [];
  for (const line of String(t || "").split(/\n+/)) {
    const s = line.trim();
    if (!s) continue;
    for (const piece of s.split(/(?<=[\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/u)) {
      for (const q of piece.split(/(?<=[。！？!?，,；;])/u)) {
        const x = q.trim();
        if (x) out.push(x);
      }
    }
  }
  return out;
}

function pickCutV2(segs) {
  const join = (arr) => arr.join("");
  if (segs.length >= 2) {
    const last = segs[segs.length - 1];
    const head = join(segs.slice(0, -1));
    if ((/[？?]$/.test(last) || /(?:吗|呢|吧)[。！？!?…]*$/.test(last)) && !/[？?]/.test(head) && lenOf(head) >= 5 && lenOf(last) >= 3) {
      let cut = segs.length - 1;
      // 逗号也是切点以后，左段末尾可能只剩「洗冰，」这种两三个字的碎段，读起来断在半句。
      // 把这种碎段跟着右边走，切点往前挪。
      while (cut > 1 && lenOf(segs[cut - 1]) <= 4) cut -= 1;
      return cut;
    }
  }
  if (segs.length >= 2) {
    const first = segs[0];
    const rest = join(segs.slice(1));
    if (lenOf(first) >= 2 && lenOf(first) <= 6 && /^(?:在|没说|.+好$|.+呢$)/.test(first) && lenOf(rest) >= 7 && !CONT.test(segs[1])) return 1;
  }
  if (lenOf(join(segs)) >= 15) {
    for (let i = 1; i < segs.length; i += 1) {
      if (lenOf(segs[i]) >= 5 && NEWSUBJ.test(segs[i]) && !CONT.test(segs[i]) && lenOf(join(segs.slice(0, i))) >= 5) return i;
    }
  }
  return -1;
}

export function planBubblesV2(raw, prev = "", maxBubbles = 2) {
  const t = String(raw || "").trim();
  if (!t) return [t];
  const cap = Math.max(1, Math.min(2, Number(maxBubbles) || 2));

  const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const flat = lines.length >= 2 ? flattenLines(lines) : t;
  if (lines.length >= 2) {
    if (cap >= 2) {
      const first = lines[0];
      const rest = flattenLines(lines.slice(1));
      if (lenOf(first) >= 2 && lenOf(rest) >= 2) return [first, rest];
    }
    return [flat];
  }

  if (lenOf(t) < 10) return [flat];
  const segs = segsOf(t);
  if (segs.length < 2) return [flat];
  const whole = segs.join("");
  if (lenOf(whole) < 22 && segs.length === 2 && CONT.test(segs[1])) return [flat];
  if (approvePairV2(segs[0], segs.slice(1).join(""), prev) && cap >= 2) return [segs[0], segs.slice(1).join("")];
  const cut = pickCutV2(segs);
  if (cut < 0) return [flat];
  const trimTail = (x) => String(x || "").replace(/[，,；;、]+$/u, "").trim();
  const left = trimTail(segs.slice(0, cut).join(""));
  const right = trimTail(segs.slice(cut).join(""));
  if (lenOf(left) < 3 || lenOf(right) < 3) return [flat];
  if (cap < 2) return [flat];
  return [left, right];
}

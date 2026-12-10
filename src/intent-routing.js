// Stateless task classifier. No session, model, or I/O dependency.

// 多步任务：既要翻记忆/聊天记录，又要动手做事 —— 直接交给满血。
export function multiStepTaskV2(text) {
  const s = String(text || '');
  if (s.length > 120) return false; // 长文是叙述/闲聊，不是任务
  const REF = '(昨天|前天|上次|之前|以前|刚才|最近|聊天记录|群里说|你说过|咱们聊|那个配方)';
  const ACT = '(调|做|推荐|查|画|写|总结|整理|安排|配|弄)';
  if (new RegExp(REF + '[^。！？!?]{0,12}' + ACT).test(s)) return true;
  if (new RegExp(ACT + '[^。！？!?]{0,12}' + REF).test(s)) return true;
  return false;
}


// 无状态的满血升级判定：只看当前文本，不读取会话、不调模型。
// 可能处理不了的：先问一句要不要认真想，得到点头再转满血。
export function mightNeedAgentV2(text) {
  const s = String(text || '');
  // 日常决策：吃什么、穿什么、去哪 —— 直接答，不用想。
  if (/^(今天|今晚|中午|晚上|明天)?\s*(吃|喝|穿|看|玩|去|点|买)(什么|啥|哪个|哪儿|哪里|点啥)/.test(s)) return false;
  // 严肃决策：涉及人生选择，先问一句再决定。
  if (/(辞职|离职|分手|离婚|结婚|搬家|买房|投资|借钱|贷款|创业|出国|读研|考公|换工作|转行|退学|要不要孩子|生不生|搬走)/.test(s)) return true;
  // 对方态度严肃：也唤起确认。
  if (/(认真问|说真的|很急|很重要|帮我拿主意|必须选一个|急事|大事)/.test(s)) return true;
  // 记忆类
  if (/你还?记得|记不记得|上次|之前|昨天|前天|聊天记录|你说过|咱们聊/.test(s)) return true;
  if (s.length > 80) return true;
  if ((s.match(/[？?]/g) || []).length >= 2) return true;
  if (/(查|搜|资料|数据|对比|统计|整理|总结)/.test(s)) return true;
  return false;
}

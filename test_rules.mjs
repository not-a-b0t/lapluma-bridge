import fs from 'node:fs';
const t = fs.readFileSync('C:/qq-bridge/src/bridge.js', 'utf8');
const m = t.match(/if \(\/\[\\?\?\uFF1F\]\/\.test\(text\) && \/[^\n]+\) return false;/);
console.log('question rule found:', Boolean(m));
const kw = t.match(/if \(\/画\|[^\n]+\) return false;/);
console.log('keyword rule found:', Boolean(kw));

// 复刻规则做样例判断
const KEY = /画|自拍|立绘|语音|唱|歌|视频|链接|搜|查|翻译|明日方舟|方舟|干员|宝可梦|精灵|调酒|鸡尾酒|咒术|邦邦|剧情|档案|记得|上次|之前说|聊过|好感|记忆/;
const FACT = /真银斩|技能|天赋|模组|材料|关卡|剧情|设定|档案|语音|台词|信赖|干员|干员名|几星|精二|专精|立绘/;
const Q = /[?？]/;
const QW = /什么|为什么|怎么|如何|哪|谁|多少|是不是|能不能|有没有|多久|几个|什么时候|干什么|干嘛|吗|呢|嘛/;
const cases = ['在吗', '今天好累', '银灰的真银斩是什么', '那件事你还记得吗', '你会唱歌吗', '晚上吃啥', '帮我画个图', '宝宝你真可爱'];
for (const c of cases) {
  const fast = !(KEY.test(c) || FACT.test(c) || (Q.test(c) && QW.test(c)) || c.length > 140);
  console.log(c, '→', fast ? 'fast' : 'agent');
}

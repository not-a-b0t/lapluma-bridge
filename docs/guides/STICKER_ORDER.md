# 收藏表情按分类重排（`scripts/reorder-stickers.mjs`）

> 一次性整理 + 可复用工具：把 QQ 账号里的一堆收藏表情从「按收藏时间乱排」改成
> 「按分类归组」，让面板上一眼能翻到想要的那类。
>
> 只**移动**，不删除、不改备注、不重新收藏 —— 随时能按快照还原。

---

## 一、为什么要重排

QQ 收藏表情面板的顺序就是收藏时间顺序：今天存一张「无语」，下周存一张「开心」，
两类的图就隔着十几张混在一起。表情一多（本账号整理时 58 张），找图基本靠翻。

SnowLuma 提供 `move_custom_face_to_front`（收藏表情移到最前），所以**不需要**「全部删除再
按顺序重新收藏」——那种做法会丢收藏时间、动画表情还得回聊天记录里重新收藏，中途失败就
留下半套收藏。纯移动可以得到任意排列，且完全可逆。

---

## 二、顺序语义（实测 SnowLuma v1.14.x）

| 事实 | 说明 |
| --- | --- |
| `fetch_custom_face_detail` 返回数组 | **旧 → 新**（最早收藏排在最前） |
| `move_custom_face_to_front` | 把目标移到**面板最前**，在数组里表现为**移动到末尾** |
| 结论 | **面板顺序 = 数组逆序**；连续 move 的调用顺序 = 期望的**数组**顺序 |

所以脚本对外（计划文件、`--plan` / `--verify` 输出）一律用「面板顺序」（面板左 → 右），
内部自己取反。改脚本时不要把这个取反弄反，否则会出现「排完之后正好倒过来」。

---

## 三、分类方案

整理时按「使用场景 + 情绪」分 6 组，组顺序 = 面板从左到右，组内按使用次数降序
（高频的靠前，少用的沉底）。整理当时的分组（括号内为备注在收藏里的写法）：

| # | 分组 | 内容 |
| --- | --- | --- |
| 1 | 开心·夸夸 | 像素滑稽笑、熊猫头 乐、竖大拇指、说得对、太强了、OK、两只企鹅摆头、全天问好、Q 版 YES 章、100 分牌 |
| 2 | 玩梗·整活 | 果汁梗、高速切割、别玩原神、新年快乐准没错、BD-7 不断电、我是小孩、那我退网 ok、皇上熊猫领板子、给社会添乱的我、自罚一杯、那我该打 |
| 3 | 可爱·亲昵 | 我自己的脸、栗毛马娘比心、龟龟、永远爱你、粉发蔫了、挑染 wink、嘤嘤嘤、哭哭兔娘、早点睡哦、星星眼捧脸 |
| 4 | 无语·吐槽 | 橘猫问号、黄脸冒汗、黑猫等回答、橘猫审视、这就破防了、关我屁事、微笑凝视、粉毛瞪眼、汤姆摊手、羊抬头、猫糊脸、博士存的表情 |
| 5 | 摆烂·自嘲 | 那我自杀好了、原地去世、说胡话、抱歉、再也不喜欢你、废物的思维、阴间人脸、猫听歌、心碎婉拒 |
| 6 | 生气·威胁 | 小羊拿刀、我要请律师、锤子、给你 0 根、黑发坏笑、Q 版 NO 章 |

分组表放在运行数据的 state 目录里（`<state>/sticker-order.json`），**不进仓库**：里面有
emoji_id（含 QQ 号），提交会触发发布前的隐私扫描。

---

## 四、计划文件格式

```json
{
  "groups": [
    { "name": "开心·夸夸", "ids": ["<emoji_id>", "<emoji_id>"] },
    { "name": "玩梗·整活", "ids": ["<emoji_id>"] }
  ]
}
```

- 组的先后 = 面板从左到右；组内顺序 = 数组里的顺序。
- 集合必须与线上收藏**完全一致**：QQ 侧新增/删除过表情，脚本会直接拒绝执行并列出差集，
  不会按旧计划乱排。改完计划再跑即可。
- 默认路径 `<state>/sticker-order.json`，可用 `--plan-file` 指定。

---

## 五、用法

在桥接目录（与 `config.json` 同级）执行：

```bash
node scripts/reorder-stickers.mjs --plan      # 打印当前顺序、目标顺序、需要移动几个位置
node scripts/reorder-stickers.mjs --apply     # 先快照，再重排，最后自动校验
node scripts/reorder-stickers.mjs --verify    # 只校验线上顺序是否等于计划
node scripts/reorder-stickers.mjs --backup    # 只快照当前顺序
node scripts/reorder-stickers.mjs --restore state/sticker-order-backup-<ts>.json
```

可选参数：`--plan-file` / `--config` / `--state-dir`（默认读 `QQ_BRIDGE_CONFIG`、
`QQ_BRIDGE_STATE_DIR` 环境变量，与桥接一致）。

`--apply` 的行为：

1. 把当前顺序写成快照 `<state>/sticker-order-backup-<时间戳>.json`；
2. 按「期望数组顺序」逐张调用 `move_custom_face_to_front`（58 张约 1 分钟）；
3. 重新拉一次收藏列表校验，不一致就报错并打印回滚命令。

---

## 六、回滚

```bash
node scripts/reorder-stickers.mjs --restore state/sticker-order-backup-<ts>.json
```

快照里存的是完整数组顺序（旧 → 新），还原时按同一套 move 算法重放；数量对不上会拒绝执行
（说明期间 QQ 侧增删过表情，需要人工重排）。

---

## 七、与 `bridge.js` 的关系

本工具**不修改** `src/bridge.js`，也不改桥接的配置读取逻辑：它独立读同一个 `config.json`
（`snowluma.httpUrl` + `accessToken`），只调用 OneBot 的两个 action。因此不受
[AGENTS.md](../../AGENTS.md)「改 bridge.js 前先对齐线上运行版」那套约束影响。

重排只改 QQ 侧的收藏顺序；本地库 `state/stickers.json` 的顺序是「入库顺序」，不会跟着变
（`mergeStickerLibrary` 保留既有顺序）。若要让 AI 侧 `qq_list_stickers` 的列表顺序也一致，
需要在桥接重启时重写该文件顺序 —— 那是另一次带重启的改动，本工具不做。

---

## 八、自检

```bash
node scripts/test-sticker-order.mjs
```

用本地假 OneBot 服务验证：面板/数组取反语义、`--apply` 后可达计划顺序、计划过期时拒绝执行、
`--backup` / `--restore` 往返一致。全程不连真 QQ。

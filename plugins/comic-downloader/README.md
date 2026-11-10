# 漫画下载 v1.0.0

按本子号把漫画下下来，拼成一个 PDF。命令行能用，也能挂进 OneBot 机器人当 `/jm` 指令。

- 下载靠 [jmcomic](https://github.com/hect0x7/JMComic-Crawler-Python)（作者 hect0x7），本包不含下载器，只含「怎么调它、怎么拼 PDF、怎么发出去」。
- 零 token：整条链路不调用任何大模型，**不花 API 钱**。
- 不依赖 npm 包（只用 Node 内置模块）。

---

## 1. 装环境

| 需要 | 说明 |
|---|---|
| Node.js ≥ 18 | `node -v` 能看到版本就行 |
| Python ≥ 3.10 + jmcomic | `pip install jmcomic` |
| Pillow（可选） | 只有当漫画图不是 JPEG 时才需要 `pip install pillow` |

检查：

```bash
node bin/jm.mjs --check
```

三个 `OK` 才算装好（下载器 / option.yml / 输出目录）。

## 2. 配配置

```bash
copy config.example.json config.json
copy option.example.yml option.yml
```

`config.json` 里最常改的两项：

- `exe`：`jmcomic` 的可执行文件全路径。**如果不想找路径，直接填 `python` 也行**——插件会自己用 `-m jmcomic` 调。
- `outDir`：下载到哪（相对路径相对插件目录）。

`option.yml` 里只需要看 `dir_rule.base_dir` 和 `proxies`。

## 3. 用

```bash
# 下载 + 拼 PDF（默认）
node bin/jm.mjs 350234

# 只下载
node bin/jm.mjs 350234 --no-pdf

# 换目录
node bin/jm.mjs 350234 --out "D:/漫画"

# 已经下好了，只想拼 PDF（不联网）
node bin/jm.mjs --pdf-from "D:/漫画/350234"
```

跑完你会看到：

```
开始下载 350234 → D:/.../漫画/350234
下载完成：50 张，用时 96.3 秒
PDF：D:/.../漫画/350234/350234.pdf（7.21MB，引擎 jpeg-passthrough，校验 通过）
```

## 4. 挂进 QQ 机器人（OneBot 11）

`adapters/onebot.mjs` 只跟你要一个函数 `onebot(action, params)`，所以 go-cqhttp / NapCat / LLOneBot / SnowLuma 都能用：

```js
import { handleJmCommand } from './adapters/onebot.mjs';

const onebot = (action, params) =>
  fetch(`http://127.0.0.1:3000/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer 你的token' },
    body: JSON.stringify(params)
  }).then((r) => r.json());

onMessage(async (event) => {
  const key = event.group_id ? `group:${event.group_id}` : `private:${event.user_id}`;
  const done = await handleJmCommand({ text: event.raw_message, key, onebot });
  if (done.handled) return;   // 归属 /jm，别再丢给大模型
});
```

它会自己做完：回「收到，开始下」→ 下载 → 拼 PDF → `upload_group_file` 发群文件（私聊走 `upload_private_file`）→ 回一句结果。PDF 太大或拼失败时自动降级成逐张发图。

## 5. 常见问题

**「下载器说成功了，但目录里没有图片」**
多半是 `option.yml` 的 `base_dir` 写错了。插件每次下载会复制一份 option 到 `<outDir>/_opt/<id>.yml` 并只改 `base_dir`/`rule`，失败时看那份文件最快。

**「找不到下载器」**
`exe` 指向的路径不存在。Windows 上 `pip install jmcomic` 装的可执行文件一般在
`C:\Users\你\AppData\Local\Programs\Python\Python3xx\Scripts\jmcomic.exe`。

**下载很慢 / 报 SSL 错**
在 `option.yml` 的 `proxies` 里填代理；或 `pip install "curl_cffi"` 后重试（默认就用 curl_cffi）。

**PDF 里的图顺序乱了**
插件按「相对路径自然序」排（`9.jpg` 排在 `10.jpg` 前面）。如果你的目录规则里没有 `Pindex`（章节序号），顺序就只能靠文件名，建议保持默认 `Bd_Aauthor_Atitle_Pindex`。

**能自动清理旧漫画吗**
`config.json` 里 `keepBusinessDays`（按天数）和 `maxAlbums`（按本数）默认都是 **0 = 不清理**。想让机器人自己清理，再打开。

## 6. 隐私与许可

- 下载内容只存在你自己机器上，本包不上报任何东西；不含任何统计/埋点。
- 图片 → PDF 在本机完成（纯 JS 直通嵌入 JPEG，不重新编码；非 JPEG 才调 Pillow 转）。
- 代码 MIT。jmcomic 是另一个项目，用它请遵守它自己的许可和所在地法律。

---

版本 1.0.0 · 文件名 `comic-downloader`

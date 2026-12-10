# 让机器人用自己的声音说话（GPT-SoVITS 接入）

> 目标：AI 在群里回话时，不再只发文字，而是**发一条语音**，音色来自你给的 3~10 秒参考音频。
>
> 链路：`qq_send_voice(text=...)` → 桥接 → GPT-SoVITS `api_v2.py`（默认 9880）→ wav → SnowLuma 的 record 段 → 网关转 SILK → QQ 语音条。

这套实现**不依赖 QQ Agent 的插件市场**：语音库发送（`voice` 参数）与现合成（`text` 参数）走同一条 record 链路，共用限流、白名单与落地校验。

> **本机装不了 GSV？**（比如只有 4 GB 内存、没显卡的云服务器）看 [GSV-REMOTE.md](GSV-REMOTE.md)：
> 把 GSV 装到另一台有显卡的机器，桥接通过 `apiUrl` 远程调用，参考音频路径填对面机器的。

---

## 1. 前置：装好 GPT-SoVITS

你需要一个能跑起来的 `api_v2.py`（**不是** webui 的 `go-webui.bat`，那是 9874）：

| 文件 | 说明 |
|---|---|
| `api_v2.py` | 合成 API，默认监听 `9880`。它所在的目录就是下文说的「GSV 根目录」 |
| `runtime\python.exe` | 整合包自带的解释器（用系统 Python 也行，但要装全依赖） |
| `GPT_SoVITS\configs\tts_infer.yaml` | 默认配置；要用底模做零样本克隆时保持原样即可 |

手动验证一次（先确认 GSV 本身没问题，再接桥接）：

```bat
cd /d <GSV 根目录>
runtime\python.exe api_v2.py -a 127.0.0.1 -p 9880
```

另开一个窗口，能听到声音才算通过：

```powershell
$body = @{
  text = "今天天气不错"; text_lang = "zh"
  ref_audio_path = "D:\声音\我的.wav"; prompt_text = "参考音频里那句话的逐字台词"; prompt_lang = "zh"
} | ConvertTo-Json
Invoke-WebRequest -Uri http://127.0.0.1:9880/tts -Method Post -ContentType 'application/json' -Body $body -OutFile test.wav
```

> 首次合成要 40 秒左右（加载模型），之后是秒级。桥接默认给 120 秒超时。

---

## 2. 准备参考音频与台词

| 项 | 要求 |
|---|---|
| 参考音频 | 3~10 秒，**只有一个人说话**，无背景音乐、无明显噪声；wav/mp3/flac/m4a/ogg 都行 |
| 参考文本 | 这段录音里说的那句话，**逐字一致**，标点也尽量一致 |

台词对不上，出来的声音就会「怪、飘、带口音」——这是零样本克隆最常见的翻车点，用 GSV 自带的语音识别转一遍最稳。

---

## 3. 填配置

编辑 `C:\qq-bridge\config.json` 的 `socialV2.gsv`（默认已写好空模板）：

| 字段 | 填什么 |
|---|---|
| `enabled` | `true` —— 总开关，默认 `false` |
| `apiUrl` | 一般不动：`http://127.0.0.1:9880`；GSV 在别的机器时填那台的地址 |
| `apiKey` | 只在远端前面挂了鉴权反代时填（作为 `Authorization: Bearer` 发出） |
| `remote` | `auto`（默认，按 apiUrl 判断）／`true`（参考音频在对面机器）／`false`（在本机）。frp 映射到本机端口时必须写 `true` |
| `autoStart` | 保持 `true`：接口没起来时自动拉起 `api_v2.py` |
| `pythonPath` | `<GSV 根目录>\runtime\python.exe`（想自动启动才填） |
| `apiScript` | `<GSV 根目录>\api_v2.py`（想自动启动才填） |
| `rootDir` | `<GSV 根目录>`（想自动启动才填） |
| `refAudioPath` | **必填**，参考音频的绝对路径，如 `D:\声音\我的.wav` |
| `refText` | **必填**，那段录音的逐字台词 |
| `refLang` | 中文录音填 `zh` |
| `textLang` | `auto`（交给 GSV 判断） |
| `gptWeights` / `sovitsWeights` | 可选：训练好的 `.ckpt` / `.pth`；留空就走底模零样本克隆 |
| `maxChars` | 超过多少字就不转语音，默认 `60` |
| `timeoutMs` | 单次合成超时，默认 `120000` |

改完重启桥接（`start.bat` 窗口里 Ctrl+C 再运行，或 `POST /api/restart`，守护循环 5 秒后自动拉起）。

> `socialV2.voice.enabled` 必须是 `true`（当前已经是）。它管「能不能发语音」，`gsv` 管「语音从哪来」。

---

## 4. 用起来

AI 侧只有一个工具，两种用法（二选一）：

| 用法 | 场景 |
|---|---|
| `qq_send_voice(key, voice="羽毛笔-10-闲置.mp3")` | 语音库里准备好的固定台词 |
| `qq_send_voice(key, text="晚安，早点睡")` | **现合成**：这句话用你的音色念出来 |

操作者也可以直接打 HTTP（控制台令牌，走 `/api/voice/send`，不需要 agent token）：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:3100/api/voice/send -Method Post `
  -Headers @{ 'x-console-token' = '<consoleToken>' } -ContentType 'application/json' `
  -Body (@{ target = 'private:2372525666'; text = '测试一句'; verify = $true } | ConvertTo-Json)
```

> AI 通道是 `POST /api/socialV2/send-voice`（要 `key` + 会话 token），那条路由只有 AI 能调。
> 两者共用同一套合成与发送链路，区别只在闸门与限流口径。

排查「现在到底能不能用」：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:3100/api/socialV2/gsv -Headers @{ 'x-console-token' = '<consoleToken>' }
```

返回里的 `ready` 表示 9880 端口通不通，`problems` 直接列出缺什么（没开开关 / 参考音频不存在 / 参考文本为空 / 接口没在跑）。

---

## 5. 行为与边界

- **不会静默降级**：合成失败就报错（错误信息会回到模型），不会偷偷改发文字让你以为发了语音。
- **`verified=true` 才算数**：发送后用 `get_msg` 回读，确认消息里真的有 record 段；没回读到就别说「我发语音了」。
- **限流独立**：语音条数按 `socialV2.voice.maxPerMinute` / `maxPerHour` 单独计，和文字额度互不影响。
- **安全**：要念的文字会过一遍敏感词审计（路径/凭据/会话令牌），音频内容本身无法审计，所以文字必须过闸；`/api/socialV2/gsv` 不返回任何绝对路径。
- **临时文件**：合成出的 wav 写在 `state/tts/`，发送后立即删除（网关已在发送时转成 SILK）。
- 语音条太长没人听：`maxChars` 默认 60，别调到几百。

---

## 6. 排错

| 现象 | 原因 | 修复 |
|---|---|---|
| `GPT-SoVITS 语音合成未启用` | `socialV2.gsv.enabled` 还是 `false` | 打开开关并重启桥接 |
| `还没配置参考音频 / 参考文本` | 两个必填项空着 | 回第 2、3 步 |
| `参考音频文件不存在` | 路径写错 | 复制绝对路径；确认文件确实在 |
| `接口没在运行…自动启动还缺配置` | 三个路径没填 | 填 `pythonPath` / `apiScript` / `rootDir`，或手动开 `api_v2.py` |
| `等了 180 秒…还是没起来` | GSV 本身起不来（显卡/依赖） | 看 `<GSV 根目录>\api-server.log`；先手动确认 GSV 能用 |
| `ref_audio_path is required` | GSV 读不到参考音频 | 换绝对路径，确认文件存在 |
| `合成超时` | 首次加载模型慢 | 调大 `timeoutMs` |
| 声音不像 | 参考文本和音频对不上 | 用 GSV 的语音识别重新转一遍台词 |
| 文字被拦截 | 触发敏感词审计 | 换种说法，别在语音里念路径/密钥 |

自检脚本（不需要真装 GSV，用假服务验证链路）：

```bat
cd /d C:\qq-bridge
node scripts\test-gsv-tts.mjs
```

---

## 7. 图形界面与命令行工具（voice-tool）

不想每次都手改 `config.json` 的话，`voice-tool/` 下有一套独立的操作端（**AI 发语音默认是关的**，这里的开关只管本工具自己）。

| 入口 | 说明 |
|---|---|
| `发语音-图形界面.cmd` | 双击启动图形界面（在 `C:\` 下，和 `C:\qq-bridge` 同级） |
| `voice-tool\voice-gui.mjs` | 图形界面本体：选参考音频、试听、按音色试合成、直接发到某个会话 |
| `voice-tool\voice-cli.mjs` | 命令行版：交互菜单，适合 SSH 进去临时发一条 |
| `voice-tool\发语音.cmd` | 命令行启动器（等价于 `node voice-cli.mjs`） |
| `voice-tool\config.example.json` | 配置模板；复制成 `config.json` 再改 |
| `voice-tool\public\voice.html` | 图形界面的页面本体 |

两个工具都复用 `C:\qq-bridge\src\voice-core.js`（同一套合成与发送实现，不是第二份拷贝），
配置读取顺序与桥接一致：先看 `voice-tool\config.json`，没有再回落到 `C:\qq-bridge\config.json` 的 `socialV2.gsv`。

```bat
cd /d C:\qq-bridge\voice-tool
node voice-cli.mjs        :: 命令行
node voice-gui.mjs        :: 图形界面（等价于双击 发语音-图形界面.cmd）
```

> 图形界面默认监听本机回环端口，不要把它暴露到公网；合成出的音频同样落在 `state/tts/` 并在发送后删除。

# SVG 画图 / 做视频（`qq_svg`）

> 状态：✅ 2026-11-03 新增。面向运维与二次开发；日常使用看 [README](../../README.md) 的「交互增强」。

## 是什么

让**文本模型自己写 SVG**，桥接把它渲染成图片或一小段视频，直接发到 QQ。

和原来的生图 API（`qq_draw`）是两条路：

| 触发 | 走哪条 | 说明 |
| --- | --- | --- |
| 「画张图」「用 SVG / 矢量 / 代码画」 | `qq_svg`（本文） | 模型写 SVG → resvg 栅格化 → PNG |
| 「做个视频」「做个动图视频」 | `qq_svg`（本文） | 单张 SVG + 运镜，或多帧 SVG 逐帧动画 → MP4 |
| 「画一张」「来张图」「生成图片」 | `qq_draw` | 原来的 88api 生图，20~60 秒 |

两套触发词在 `qq-chat-v2` preset 的【画图】【SVG 画图 / 做视频】两段里写死，改词只改那里。

## 为什么在服务器上

渲染完全在**桥接进程**里完成，也就是线上阿里云那台机器：

```
模型（DSH）──qq_svg──► 桥接 /api/socialV2/svg ──► src/svg-render.js
                                                    ├─ @resvg/resvg-js → PNG
                                                    └─ ffmpeg → MP4（H.264）
                                                    └──► OneBot image/video 段 → QQ
```

不依赖操作者的 Windows 电脑（那台只负责 TTS/ASR 隧道），本机关机后照样能画。
视频上传也由 SnowLuma 自己处理缩略图与时长，桥接只负责生成合法 MP4。

## 工具参数（`mcp__snowluma__qq_svg`）

| 参数 | 说明 |
| --- | --- |
| `key` / `token` | 会话 key（`group:群号` / `private:QQ号`）与会话令牌 |
| `kind` | `image`（默认）或 `video` |
| `svg` | 完整 SVG 源码；画图和「单张 + 运镜」视频必需 |
| `frames` | 逐帧动画用：2~60 个完整 SVG（与 `svg` 二选一，做 video 时） |
| `motion` | 单张视频的运镜：`zoom-in` / `zoom-out` / `pan-left` / `pan-right` / `pan-up` / `pan-down` / `pulse` / `shake` / `float` / `none` |
| `seconds` | 视频时长，1~12 秒，默认 4 |
| `fps` | 单张 + 运镜的帧率，12~30，默认 24 |
| `width` / `height` | 画布上限：图片默认 900、视频默认 720（按 SVG 比例适配，最大 1280） |
| `background` | 背景色（十六进制；视频留边与静帧背景） |
| `caption` | 图片下方说明（≤200 字）；**视频不能带**，想说的话让模型另发一条 `qq_send_message` |

## 安全边界

- SVG 只被 resvg **静态**解析，不执行脚本；含 `<script>` / `<foreignObject>` / `DOCTYPE` /
  实体声明 / `on*=` 事件 / 外部 `http(s)://`、`file://`、相对路径引用的 SVG 一律拒绝。
- 硬上限：源码 120k 字符、单帧最长边 1280 / 250 万像素、视频 60 帧 / 12 秒 / 12MB；
  工作目录在系统临时目录，发完即删。
- 发送目标仍走 `allow.private` / `allow.groups` 白名单、reserved2 会话令牌、静默模式与
  发送频率限制；caption 和普通文本一样过敏感信息审计。
- 模型不能指定任意本地文件：工具只接受 SVG 字符串，桥接只发自己渲染出来的东西。

## 安装 / 部署

1. `npm install`（会装上 `@resvg/resvg-js`，Windows x64 预编译，无需编译工具链）。
2. 确认 ffmpeg 可用：优先 `config.json` 的 `socialV2.svg.ffmpegPath`，其次
   `socialV2.voice.ffmpegPath` / `FFMPEG_PATH`，再次仓库 `bin/ffmpeg.exe`，最后 PATH。
3. 重启桥接；preset 改过的话按 [DSH_SETUP](DSH_SETUP.md) 重新生成 patch 并重启 DSH。
4. 自检：`npm run test:svg`（离线；没有 ffmpeg 时视频段会跳过并说明）。

线上部署只多两个文件（`src/svg-render.js` + `src/mcp-snowluma-safe.js` 里的工具），
外加 `src/bridge.js` 的 `/api/socialV2/svg` 路由；preset 人格文本同步到
`dsh/agent-presets/qq-chat-v2/agent.cordis.yml` 与 `plugins/qq-agent-presets/presets/qq-chat-v2.patch.yml`。

## 已知限制

- resvg 不支持 CSS/SMIL 动画；「视频」用多帧 SVG 或 ffmpeg 运镜实现，不是浏览器级动画。
- 只支持静态 SVG 子集（形状 / 路径 / 渐变 / 文字 / 滤镜基础能力），外部图片与 web 字体不允许。
- 模型写 SVG 的能力决定成图质量；写坏了会返回可读错误，prompt 里要求最多重试一两次。

# 按会话分配模型线路（modelRoutes）

> 场景：同一个 QQ 机器人，在不同群里用不同 provider/model。
> 例如：默认群用「羽毛笔」线路，某两个群用「明日方舟群」线路。

## 配置

`config.json` 的 `dsh` 段：

```jsonc
"dsh": {
  "provider": "ymb",                 // 默认线路的 provider（DSH 里的 provider id）
  "model": "deepseek-v4.1-flash",    // 默认线路的 model id
  "reasoningEffort": "",             // 留空 = 不指定思考档位（中转通常不支持）
  "modelRoutes": {
    "group:939242479": { "provider": "mrfz", "model": "deepseek-v4.1-flash" },
    "group:561157996": { "provider": "mrfz", "model": "deepseek-v4.1-flash" }
  }
}
```

- `modelRoutes` 的键是**会话 key**：`group:<群号>` 或 `private:<QQ号>`，和 `state/sessions.json`、控制台日志里的写法一致。
- 值只能是 `provider` / `model` / 可选 `reasoningEffort`，其它字段会被忽略（避免把任意参数塞进 `selectModel`）。
- 没命中的会话一律走 `dsh.provider` / `dsh.model`。

改完重启桥接（控制台 `POST /api/restart`，或 `start.bat` 窗口 Ctrl+C 重开）。之后**下一条消息**就会 `selectModel` 到新线路，不需要重建会话，也不影响聊天记录。

## 生效时机与验证

- 桥接在 `ensureSession()` 里按 key 解析线路并调用 `session/selectModel`；每个会话每进程只应用一次（切思考档位会重置这个缓存）。
- 日志里会打印：

  ```
  已设置会话模型 session-xxxx (group:939242479) -> mrfz/deepseek-v4.1-flash（按 modelRoutes 覆盖）
  ```

- `GET /api/dsh/model` 会回显 `provider` / `model` / `routes`，可以直接核对有没有读进配置。
- DSH 侧 `session/list` 里每个会话的 `modelSelection.next` 就是「下一轮要用的线路」；`lastUsed` 是上一轮实际用的，所以刚改完时两者会不一致，下一轮之后就对上了。

## 注意

- **思考档位**：`ymb` / `mrfz` 这类 OpenAI 兼容中转通常不声明 reasoning effort，带档位会被 DSH 拒成
  `session/model-unavailable: ... does not support reasoning effort`。桥接的处理是「带档位失败 → 自动去掉档位重试一次」，
  所以默认线路填中转时建议把 `reasoningEffort` 留空，省掉这次多余请求。
- `selectModel` 除了会话级设置，还会写 DSH 的全局默认模型（`agent-default-model`）。
  浏览器里新建的 DSH 会话会跟着变，这是既有行为；桥接启动后第一个应用线路的会话决定最终值。
- 图片识别依赖 provider 声明的 `input` 里含 `image`（见 [GSV-VOICE.md](GSV-VOICE.md) 旁边的模型能力说明）。
  换到不支持图片的线路后，`qq_get_message_images` 会重新变成「看不见图」。

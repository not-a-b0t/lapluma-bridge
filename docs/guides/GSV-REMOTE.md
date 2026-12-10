# GPT-SoVITS 跨机器部署（GSV 在有显卡的电脑上，桥接在这台 ECS 上）

> 适用场景：跑 QQ 机器人（qq-bridge）的机器**没有 GPU、内存很小**（本机就是 2 核 / 3.86 GB / 无显卡的阿里云 ECS），
> 而 GSV 需要显卡 + 8 GB 以上内存。这时把 GSV 装到另一台机器，桥接通过 HTTP 调它。

```
┌─────────────────────────┐          HTTP /tts          ┌──────────────────────────┐
│  这台 ECS（跑着 QQ 机器人）│  ───────────────────────▶  │  有显卡的电脑（GSV）        │
│  qq-bridge + SnowLuma    │   参考音频/权重路径都在对面   │  api_v2.py 监听 :9880     │
└─────────────────────────┘  ◀───────────────────────  └──────────────────────────┘
                                   返回 wav 字节
```

关键点：**`refAudioPath` / `gptWeights` / `sovitsWeights` 填的是「GSV 那台机器上」的路径**，
本机不需要有这些文件。用 `socialV2.gsv.remote` 明确告诉桥接这件事。

---

## 一、在显卡机器上装 GSV

### 0. 一键脚本（Windows，推荐）

把 `qq-bridge\deploy\gsv-install.ps1` 拷到显卡机器上，普通 PowerShell 运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\gsv-install.ps1 -CheckOnly     # 先体检：显卡/内存/磁盘
powershell -ExecutionPolicy Bypass -File .\gsv-install.ps1                # 真装（默认 D:\AI, CU126, ModelScope）
```

它会：查显卡与空间 → 没 conda 就静默装 Miniconda → 拉代码 → 建 `gsv` 环境（Python 3.10）
→ 调官方 `install.ps1` 下底模并装 CUDA 版 PyTorch → 在仓库里生成 `start-gsv.bat`。
参数：`-Root D:\AI`（装哪）、`-Device CU126|CU128|CPU`（CUDA 版本；40/50 系可试 CU128）、
`-Source ModelScope|HF-Mirror|HF`（国内用 ModelScope 最稳）。

装完双击 `start-gsv.bat` 即可，它已经带 `-a 0.0.0.0`。

### 1.（手动）装 Miniconda（官方安装脚本依赖 conda）

<https://docs.conda.io/en/latest/miniconda.html> → 下载 Windows 64-bit → 安装时勾选「Add to PATH」（或之后用 Anaconda Prompt）。

### 2. 拉代码 + 建环境

```powershell
# 建议放在空间充足的盘，例如 D:\AI
cd D:\AI
git clone https://github.com/RVC-Boss/GPT-SoVITS.git
cd GPT-SoVITS
conda create -n gsv python=3.10 -y
conda activate gsv
python -V    # 必须是 3.10.x
```

> 没有 git？直接下 <https://github.com/RVC-Boss/GPT-SoVITS/archive/refs/heads/main.zip> 解压，效果一样。

### 3. 跑官方安装脚本（下模型 + 装 torch/依赖）

```powershell
# 显卡是 RTX 40/50 系 → CU126；RTX 30 系也建议 CU126；很新的 50 系可试 CU128
# -Source：国内优先 ModelScope（不翻墙也能下）；有梯子用 HF
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Device CU126 -Source ModelScope
```

它做四件事：conda 装 ffmpeg/cmake → 下 `pretrained_models.zip`（底模，零样本克隆够用）+ G2PW 词典 →
装对应 CUDA 版 PyTorch → 装 `requirements.txt`。全流程约 10~30 分钟，取决于网速。

> 想用人声分离（UVR5）再加 `-DownloadUVR5`，纯 TTS 用不到。

> **Linux 显卡机器**：`git clone` 后 `conda create -n gsv python=3.10 -y && conda activate gsv`，
> 装 `ffmpeg cmake`（apt 或 conda），再 `pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu126`，
> 然后 `pip install -r extra-req.txt --no-deps && pip install -r requirements.txt`，
> 底模从 `https://hf-mirror.com/XXXXRT/GPT-SoVITS-Pretrained` 下 `pretrained_models.zip` 解压到 `GPT_SoVITS/`。

### 4. 启动 API（必须 `-a 0.0.0.0`）

```powershell
conda activate gsv
cd D:\AI\GPT-SoVITS
python api_v2.py -a 0.0.0.0 -p 9880 -c GPT_SoVITS/configs/tts_infer.yaml
```

`-a 127.0.0.1` 是默认值，**只允许本机访问**，跨机器必须 `0.0.0.0`。

### 5. 准备参考音频（在 GSV 那台机器上）

放一个 3~10 秒、只有一个人说话、无 BGM 的 wav/mp3，例如 `D:\voice\ref.wav`，
并记住它**逐字的台词**。测试：

```powershell
$body = @{
  text = "测试一句"; text_lang = "zh"
  ref_audio_path = "D:\voice\ref.wav"; prompt_text = "参考音频里那句话"; prompt_lang = "zh"
} | ConvertTo-Json
Invoke-WebRequest -Uri http://127.0.0.1:9880/tts -Method Post -ContentType 'application/json' -Body $body -OutFile test.wav
# 能听到 test.wav 才算 GSV 本身没问题
```

---

## 二、打通网络（三选一）

### 方案 A：Tailscale（推荐，免费、加密、不用改路由器）

两台机器都装 <https://tailscale.com/download>，登录同一账号，然后：

```powershell
# 显卡机器上查它的 Tailscale IP（100.x.y.z）
tailscale ip -4
```

在**这台 ECS** 上：

```powershell
tailscale ping 100.x.y.z     # 通就说明组网成功
```

桥接配置里写 `http://100.x.y.z:9880`。优点是全程 WireGuard 加密、9880 不用暴露到公网。

### 方案 B：frp（ECS 有公网 IP 时）

- ECS 跑 `frps`（只监听 127.0.0.1 或安全组只放行显卡机器的 IP）
- 显卡机器跑 `frpc`，把本地 9880 映射到 ECS 的 127.0.0.1:9880
- 桥接写 `http://127.0.0.1:9880`，**并把 `socialV2.gsv.remote` 设成 `true`**
  （否则桥接会以为参考音频在本机，去 stat 一个不存在的文件）

### 方案 C：公网直连（不推荐）

直接在安全组/防火墙放行 9880 让别人连。`api_v2.py` **没有任何鉴权**，等于把 TTS 接口送人。
真要这么做，至少套一层带鉴权的反代，并把 `socialV2.gsv.apiKey` 填上（桥接会带 `Authorization: Bearer <key>`）。

---

## 三、这台 ECS 上的配置

`C:\qq-bridge\config.json` → `socialV2.gsv`：

```jsonc
{
  "enabled": true,
  "apiUrl": "http://100.x.y.z:9880",   // 方案 A；方案 B 用 127.0.0.1 且 remote=true
  "apiKey": "",                         // 反代要鉴权时才填
  "remote": "auto",                     // A 用 auto；B（frp 映射到本机）必须改 true
  "autoStart": false,                   // 远端不用本机拉起，关掉更清晰
  "refAudioPath": "D:\\voice\\ref.wav",  // ★ 对面机器上的路径，不是本机的
  "refText": "参考音频里那句话",           // ★ 逐字，标点也要对
  "refLang": "zh",
  "textLang": "auto",
  "maxChars": 60,
  "timeoutMs": 120000
}
```

改完重启桥接（控制台 `POST /api/restart`，或 `start.bat` 窗口 Ctrl+C 重开）。

---

## 四、验证

```powershell
$h = @{ 'x-console-token' = '1234567890123456' }

# 1) 连通性与配置问题一次看全
Invoke-RestMethod -Uri http://127.0.0.1:3100/api/socialV2/gsv -Headers $h

# 2) 只校验不发送（不会产生 QQ 消息）
Invoke-RestMethod -Uri http://127.0.0.1:3100/api/voice/send -Method Post -ContentType 'application/json' -Headers $h `
  -Body (@{ target = 'private:2372525666'; text = '测试'; dryRun = $true } | ConvertTo-Json)

# 3) 真发一条（会真的发到 QQ）
Invoke-RestMethod -Uri http://127.0.0.1:3100/api/voice/send -Method Post -ContentType 'application/json' -Headers $h `
  -Body (@{ target = 'private:2372525666'; text = '语音测试'; verify = $true } | ConvertTo-Json)
```

看返回：`ready:true` + `ok:true` + `verified:true` 才算端到端通了。

---

## 五、排错

| 现象 | 原因 | 处理 |
|---|---|---|
| `连不上远端 GPT-SoVITS` | 端口没通 | 显卡机器 `python api_v2.py -a 0.0.0.0`；`tailscale ping` 通不通；防火墙放行 9880 |
| `连上但 HTTP 400 ref_audio_path is required` | 参考音频路径对面读不到 | 用对面机器上的**绝对路径**，确认 `Test-Path` 为真 |
| `远程模式不校验本机参考音频` 却报文件不存在 | `remote` 没设 | frp 场景把 `remote` 设 `true` |
| `合成超时` | 首次加载模型慢 / GPU 显存不足 | 调大 `timeoutMs`；先手动跑一次 webui 确认显存够 |
| 声音不像 | 参考文本与音频对不上 | 用 GSV 的语音识别（ASR）重新转写台词 |
| 401 / 403 | 反代加了鉴权 | 填 `apiKey`，桥接会带 `Authorization: Bearer` |

---

## 六、安全提醒

- `api_v2.py` **无鉴权**：能访问端口的人都能让卡烧起来。优先 Tailscale；退而求其次用 frp + 安全组白名单。
- 不要把 9880 直接暴露到公网；不要在里面放来路不明的参考音频。
- 桥接的 `/api/socialV2/gsv` 只返回 `refAudio` 的文件名，不会泄露对面机器的完整路径。

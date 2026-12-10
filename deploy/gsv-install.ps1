# gsv-install.ps1 — 在「有 NVIDIA 显卡的那台 Windows 机器」上装 GPT-SoVITS（api_v2 服务）
#
# 用法（普通 PowerShell，不需要管理员；装在 D:\AI 这种非系统盘最省事）：
#   powershell -ExecutionPolicy Bypass -File .\gsv-install.ps1
#   powershell -ExecutionPolicy Bypass -File .\gsv-install.ps1 -Device CU128 -Source HF-Mirror
#   powershell -ExecutionPolicy Bypass -File .\gsv-install.ps1 -CheckOnly     # 只体检，不装
#
# 它做的事：查显卡/磁盘 → 装 Miniconda（没有才装）→ 拉 GPT-SoVITS 代码 → 建 conda 环境
#          → 调官方 install.ps1（下底模 + 装 CUDA 版 PyTorch）→ 生成 start-gsv.bat
#
# 注意：这是给「另一台机器」用的；跑 QQ 机器人的那台 ECS 上没有显卡，装了也跑不动。

param(
    [string]$Root = 'D:\AI',
    [ValidateSet('CU126', 'CU128', 'CPU')][string]$Device = 'CU126',
    [ValidateSet('ModelScope', 'HF-Mirror', 'HF')][string]$Source = 'ModelScope',
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest 的进度条会拖慢下载
# 老 Windows 默认不启用 TLS 1.2，下载 hub 会直接连不上
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

function Info($msg) { Write-Host "[INFO] " -ForegroundColor Cyan -NoNewline; Write-Host $msg }
function Ok($msg) { Write-Host "[ OK ] " -ForegroundColor Green -NoNewline; Write-Host $msg }
function Warn($msg) { Write-Host "[WARN] " -ForegroundColor Yellow -NoNewline; Write-Host $msg }
function Die($msg) { Write-Host "[FAIL] " -ForegroundColor Red -NoNewline; Write-Host $msg; exit 1 }

# ── 1. 体检 ────────────────────────────────────────────────────────────────
Info "检查显卡…"
$gpu = $null
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    $gpu = (& nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>$null | Select-Object -First 1)
}
if ($gpu) {
    Ok "GPU: $gpu"
} else {
    Warn "没检测到 NVIDIA 显卡（nvidia-smi 不可用）"
    if ($Device -ne 'CPU') { Warn "当前 -Device=$Device 需要 CUDA 驱动；没有显卡请改用 -Device CPU（会很慢）" }
}

Info "检查磁盘…"
$drive = (Split-Path -Qualifier $Root)
if (-not (Test-Path "$drive\")) { Die "磁盘 $drive 不存在，换个 -Root（例如 D:\AI 或 C:\AI）" }
$freeGB = [math]::Round((Get-PSDrive -Name $drive.TrimEnd(':') -ErrorAction SilentlyContinue).Free / 1GB, 1)
Info "  $Root 所在盘剩余 $freeGB GB"
if ($freeGB -lt 15) { Warn "底模 + PyTorch 大约需要 12~15 GB，空间偏紧，可能装到一半失败" }

Info "检查内存…"
$ramGB = [math]::Round((Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize / 1MB, 1)
Info "  物理内存 $ramGB GB"
if ($ramGB -lt 8) { Warn "GSV 推理建议 8 GB 以上内存，当前 $ramGB GB 可能 OOM" }

if ($CheckOnly) {
    Info "-CheckOnly 结束：以上是体检结果，没有做任何改动。"
    Info "去掉 -CheckOnly 再跑一次就会真正安装。"
    exit 0
}

# ── 2. Miniconda ───────────────────────────────────────────────────────────
Info "检查 conda…"
$condaExe = $null
if (Get-Command conda -ErrorAction SilentlyContinue) {
    $condaExe = (Get-Command conda).Source
} else {
    $candidate = Join-Path $Root 'miniconda3\Scripts\conda.exe'
    if (Test-Path $candidate) { $condaExe = $candidate }
}
if (-not $condaExe) {
    Info "没装 conda，正在下载 Miniconda3（约 90 MB）…"
    $mini = Join-Path $env:TEMP 'miniconda3-installer.exe'
    Invoke-WebRequest -Uri 'https://repo.anaconda.com/miniconda/Miniconda3-latest-Windows-x86_64.exe' -OutFile $mini
    Info "静默安装到 $Root\miniconda3 …"
    Start-Process -FilePath $mini -ArgumentList "/InstallationType=JustMe", "/RegisterPython=0", "/S", "/D=`"$Root\miniconda3`"" -Wait
    $condaExe = Join-Path $Root 'miniconda3\Scripts\conda.exe'
    if (-not (Test-Path $condaExe)) { Die "Miniconda 安装失败，请手动安装后重跑本脚本" }
}
Ok "conda: $condaExe"
$condaRoot = Split-Path (Split-Path $condaExe -Parent) -Parent

# ── 3. 代码 ────────────────────────────────────────────────────────────────
$repo = Join-Path $Root 'GPT-SoVITS'
if (Test-Path (Join-Path $repo 'api_v2.py')) {
    Ok "代码已存在：$repo"
} else {
    New-Item -ItemType Directory -Force -Path $Root | Out-Null
    if (Get-Command git -ErrorAction SilentlyContinue) {
        Info "git clone …"
        & git clone --depth 1 https://github.com/RVC-Boss/GPT-SoVITS.git $repo
        if ($LASTEXITCODE -ne 0) { Die "git clone 失败（网络？）" }
    } else {
        Info "没有 git，下载 zip …"
        $zip = Join-Path $env:TEMP 'gsv-main.zip'
        Invoke-WebRequest -Uri 'https://codeload.github.com/RVC-Boss/GPT-SoVITS/zip/refs/heads/main' -OutFile $zip
        Expand-Archive -Path $zip -DestinationPath $Root -Force
        Move-Item -Path (Join-Path $Root 'GPT-SoVITS-main') -Destination $repo -Force
        Remove-Item $zip -Force
    }
    Ok "代码就绪：$repo"
}

# ── 4. conda 环境 ──────────────────────────────────────────────────────────
Info "准备 conda 环境 gsv（python 3.10）…"
$envs = & $condaExe env list
if ($envs -match '(?m)^\s*gsv\s') {
    Ok "环境 gsv 已存在"
} else {
    & $condaExe create -n gsv python=3.10 -y
    if ($LASTEXITCODE -ne 0) { Die "创建 conda 环境失败" }
    Ok "环境 gsv 已创建"
}

# ── 5. 官方安装脚本（下底模 + 装 torch 与依赖）──────────────────────────────
Info "调用官方 install.ps1（-Device $Device -Source $Source），这一步最久，10~30 分钟…"
$installer = Join-Path $repo 'install.ps1'
if (-not (Test-Path $installer)) { Die "找不到 $installer，仓库结构可能变了，请改用官方文档手动安装" }
# conda run 会把 gsv 环境的 python/pip 放进 PATH；install.ps1 里的 `conda install` 仍用 base 的 conda。
$env:PATH = "$condaRoot;$condaRoot\Scripts;$condaRoot\condabin;$env:PATH"
& $condaExe run -n gsv --no-capture-output powershell -ExecutionPolicy Bypass -File $installer -Device $Device -Source $Source
if ($LASTEXITCODE -ne 0) { Die "官方安装脚本失败，看上面的报错；常见原因是网络或 CUDA 版本不匹配" }
Ok "依赖与模型安装完成"

# ── 6. 生成启动脚本 ────────────────────────────────────────────────────────
$startBat = Join-Path $repo 'start-gsv.bat'
$bat = @"
@echo off
chcp 65001 >nul
call "$condaRoot\Scripts\activate.bat" gsv
cd /d "%~dp0"
echo GPT-SoVITS API: http://0.0.0.0:9880  （-a 0.0.0.0 才允许另一台机器连进来）
python api_v2.py -a 0.0.0.0 -p 9880 -c GPT_SoVITS/configs/tts_infer.yaml
pause
"@
Set-Content -Path $startBat -Value $bat -Encoding UTF8
Ok "已生成启动脚本：$startBat"

# ── 7. 收尾提示 ────────────────────────────────────────────────────────────
Write-Host ''
Ok "安装完成。接下来："
Write-Host "  1) 双击 $startBat 启动（第一次加载模型约 40 秒）"
Write-Host "  2) 在 GSV 机器上放参考音频，例如 $Root\voice\ref.wav（3~10 秒、单人、无 BGM）"
Write-Host "  3) 本机自测：Invoke-WebRequest http://127.0.0.1:9880/tts -Method Post -ContentType 'application/json' ``"
Write-Host "       -Body (@{text='测试';text_lang='zh';ref_audio_path='$Root\voice\ref.wav';prompt_text='台词';prompt_lang='zh'}|ConvertTo-Json) -OutFile test.wav"
Write-Host "  4) 网线打通：装 Tailscale，两边登录同一账号，用 tailscale ip -4 取到这台机器的 100.x 地址"
Write-Host "  5) 回到跑 QQ 机器人的那台机器，把 socialV2.gsv.apiUrl 改成 http://100.x.y.z:9880，"
Write-Host "     refAudioPath 填这台的绝对路径、refText 填逐字台词、enabled 设 true，然后重启桥接"
Write-Host "  详见 qq-bridge/docs/guides/GSV-REMOTE.md"

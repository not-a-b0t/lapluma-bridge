# 服务器部署（Linux + systemd）

> 面向「把桥接从本机 Windows 搬到服务器长期运行」的部署说明。
> 本机版继续用 `start.bat`（崩溃自动重启）；服务器版用 systemd 托管，配置与运行数据放在
> 仓库外，升级时只替换代码。仓库代码结构上，配置层已抽到
> [`src/bridge-config.js`](../../src/bridge-config.js)，部署相关的两个路径由环境变量控制。

---

## 一、先确认拓扑：SnowLuma 在哪里

这是部署前唯一必须先想清楚的事。SnowLuma 用 Windows 原生组件挂进 QQ 客户端，
**本桥接不安装、不启动、不打包 SnowLuma**（EULA §5.4；见 [RULES.md](../../RULES.md) 与
[SECURITY_BASELINE.md](SECURITY_BASELINE.md)）。因此有两种可行的服务器拓扑：

| 拓扑 | 组成 | 说明 |
| --- | --- | --- |
| **A. 全在 Windows 主机** | QQ + SnowLuma + DSH + 桥接 | 当前支持最完整。桥接能读 SnowLuma 的按账号配置，换号后 token 自愈照常工作。守护仍用 `start.bat`，或把 `start.bat` 注册成计划任务/Windows 服务。本文的 systemd 部分不适用。 |
| **B. Linux 服务器 + Windows 上的 SnowLuma** | Linux：DSH + 桥接；Windows：QQ + SnowLuma | 可以跑，但桥接**读不到** SnowLuma 本机的 `config/onebot_<QQ>.json`，而 HTTP token 与 WS token 是两个不同的值。必须把该配置文件同步到服务器（见 §5），或让桥接跑在 SnowLuma 那台 Windows 上。 |

下面的步骤按**拓扑 B（Linux + systemd）** 写；拓扑 A 只需要看 §4 的配置说明。

> DSH 在 Linux 上跑时，让桥接与 DSH 用**同一个系统用户**：桥接靠 `~/.dsh` 里的持久化签名密钥
> 离线铸造会话 Cookie。DSH 在另一台机器上时（非回环 `dsh.baseUrl`）才需要
> `dsh.allowRemote: true`，且只能用 `dsh.authToken`（进程启动凭据，DSH 重启就变），
> 维护成本高——不推荐把 DSH 单独拆走。

---

## 二、准备系统用户与目录

```bash
# 与 DSH 用同一个用户（这里示例 qqbridge）；已有 DSH 用户就复用那个用户
sudo useradd --system --create-home --shell /usr/sbin/nologin qqbridge

# 代码目录（只读运行，升级时 git pull）
sudo git clone <本仓库地址> /opt/qq-bridge
cd /opt/qq-bridge
sudo -u qqbridge npm ci          # 会执行 postinstall，修补 @snowluma/sdk
```

> 仓库是私有的：用部署密钥/`gh auth` 克隆，不要把 token 写进脚本。
> 没有 npm 时也可用 `pnpm install`。

---

## 三、安装 DSH 端（preset + MCP）

在 **DSH 所在机器**上执行，装完必须重启 DSH：

```bash
cd /opt/qq-bridge
sudo -u qqbridge node scripts/setup-dsh.mjs
sudo systemctl restart dsh        # 按你的 DSH 启动方式重启
```

这一步把 `qq-chat` / `qq-chat-v2` preset 与三个 MCP server 挂进 DSH。
漏做的话桥接能启动，但群聊会话会拒绝创建（fail-closed），QQ 上表现为完全没反应。

---

## 四、配置与运行数据放到仓库外

服务器版把「配置」与「运行数据」都放在仓库之外，升级代码不会碰它们：

| 路径 | 内容 | 权限 |
| --- | --- | --- |
| `/etc/qq-bridge/env` | 环境变量（配置文件/数据目录路径） | `root:qqbridge 0640` |
| `/var/lib/qq-bridge/config.json` | 运行配置（白名单、令牌、SnowLuma 端点；桥接会热更新） | `qqbridge 0600` |
| `/var/lib/qq-bridge/state/` | 会话映射、日志、锁、控制台令牌 | `qqbridge 0700` |

```bash
sudo install -d -o qqbridge -g qqbridge -m 700 /var/lib/qq-bridge
sudo install -d -o root -g qqbridge -m 750 /etc/qq-bridge

sudo install -o qqbridge -g qqbridge -m 600 config.example.json /var/lib/qq-bridge/config.json
sudo install -o root -g qqbridge -m 640 deploy/qq-bridge.env.example /etc/qq-bridge/env
```

编辑 `/var/lib/qq-bridge/config.json`（至少改这几项）：

```jsonc
{
  "dsh": { "baseUrl": "http://127.0.0.1:3080" },   // DSH 在服务器本机
  "snowluma": {
    "wsUrl": "ws://<SnowLuma 主机>:3001",
    "httpUrl": "http://<SnowLuma 主机>:3000",
    "accessToken": "<OneBot HTTP token>",           // 不是 WS token，两者不同
    "homeDir": "/var/lib/qq-bridge/snowluma",       // 见 §5（拓扑 B 必填）
    "followDiscoveredEndpoint": false               // 远端 SnowLuma 必须关，否则会跟随到 127.0.0.1
  },
  "allow": { "groups": ["<群号>"], "private": ["<QQ号>"] },
  "consolePort": 3100,
  "consoleToken": ""                                 // 留空则自动生成到 state/console-token
}
```

> `allow` 为空且 `allowAllWhenEmpty` 不为 `true` 时**不响应任何消息**（刻意的 fail-closed）。
> 模板 `config.example.json` 里白名单是空数组，记得填。
> 不要在仓库里留真实 `config.json`；它本来就被 `.gitignore` 排除。

---

## 五、拓扑 B：把 SnowLuma 的按账号配置同步到服务器

桥接的 token 自愈会读 SnowLuma 的 `config/onebot_<QQ号>.json`。SnowLuma 在另一台
Windows 主机上时，把这个文件（**只这一个**，不需要整份安装）同步到服务器：

```bash
# 服务器上的目标目录结构必须是 <homeDir>/config/onebot_<QQ>.json
sudo install -d -o qqbridge -g qqbridge -m 700 /var/lib/qq-bridge/snowluma/config
# 例：从 Windows 主机只读挂载 / 定时 scp（文件含 HTTP/WS token，传输走 SSH）
scp '<user>@<snowluma-host>:C:/SnowLuma/config/onebot_<QQ>.json' \
    /var/lib/qq-bridge/snowluma/config/
sudo chown qqbridge:qqbridge /var/lib/qq-bridge/snowluma/config/onebot_*.json
sudo chmod 600 /var/lib/qq-bridge/snowluma/config/onebot_*.json
```

- `homeDir` 指到 `/var/lib/qq-bridge/snowluma`，`followDiscoveredEndpoint: false`。
- 换 QQ 账号后重新同步一次；自愈会从这份文件里取**该账号的 WS token**，WS 连 `wsUrl`、
  HTTP 用 `config.json` 里的 `accessToken`。
- 不想在服务器上放 SnowLuma 配置：把桥接留在 Windows 主机（拓扑 A），或接受 WS 1006
  反复重连（不推荐）。

---

## 六、systemd 托管

```bash
sudo cp deploy/qq-bridge.service /etc/systemd/system/qq-bridge.service
sudo systemctl daemon-reload
sudo systemctl enable --now qq-bridge
sudo systemctl status qq-bridge --no-pager
sudo journalctl -u qq-bridge -f
```

单元文件要点（见 [`deploy/qq-bridge.service`](../../deploy/qq-bridge.service)）：

- `WorkingDirectory=/opt/qq-bridge`，`ExecStart=/usr/bin/node src/bridge.js`；
- `EnvironmentFile=/etc/qq-bridge/env` 提供 `QQ_BRIDGE_CONFIG` / `QQ_BRIDGE_STATE_DIR`；
- `StateDirectory=qq-bridge`（即 `/var/lib/qq-bridge`，0700）；
- `Restart=always` + `RestartSec=5`：崩溃自动拉起（替代 `start.bat` 的 5 秒循环）；
- `KillSignal=SIGTERM`：桥接会保存 `sessions.json` 并释放单实例锁。

Node 由 nvm/volta 管理时，把 `ExecStart` 改成绝对路径（`which node` 的输出）；
用 `node` 的绝对路径时 systemd 不读 shell 的 PATH。

---

## 七、上线前自检

```bash
cd /opt/qq-bridge
set -a; . /etc/qq-bridge/env; set +a
node scripts/preflight-server.mjs
```

脚本只读、不打印令牌，检查：Node 版本、依赖、配置可解析、state 与配置权限、白名单是否为空、
控制台端口、DSH/SnowLuma 连通性、`followDiscoveredEndpoint` 与 `homeDir`、ffmpeg。
退出码 1 表示必需项失败；警告不阻断启动，但建议处理完再上线。

---

## 八、验证收发

桥接只把控制台绑在 `127.0.0.1`（Host 头校验也只认本机）。远程看控制台请用 SSH 隧道：

```bash
ssh -L 3100:127.0.0.1:3100 <user>@<server>
# 本地浏览器打开 http://127.0.0.1:3100
```

命令行探活（令牌在 state 里，别贴到公开地方）：

```bash
TOKEN=$(sudo cat /var/lib/qq-bridge/state/console-token)
curl -s -H "x-console-token: $TOKEN" http://127.0.0.1:3100/api/status | head -c 500
```

然后按本机版同样的方式在 QQ 上给机器人发一条消息，日志里应看到
`SnowLuma 已连接` → `新会话 ...` → `已投递 ...` → `agent 回复`。
日志同时写入 `journalctl` 与 `/var/lib/qq-bridge/state/bridge.log`。

> 首次启动 WS 连接出现一次 `code=1006` 是正常的：HTTP token 与 WS token 不同，
> 自愈后才会稳定连接（见 [README.md](../../README.md) 的「已知行为」）。
> 如果一直 1006：检查 `homeDir` 下的 `onebot_<QQ>.json` 是否同步、`followDiscoveredEndpoint`
> 是否为 `false`、以及 SnowLuma 的 WS 端口是否对服务器放行。

---

## 九、升级与回滚

```bash
sudo systemctl stop qq-bridge
sudo -u qqbridge git -C /opt/qq-bridge pull --ff-only
cd /opt/qq-bridge && sudo -u qqbridge npm ci
sudo systemctl start qq-bridge
```

- 配置与状态在 `/var/lib/qq-bridge`，`git pull` 不会覆盖；升级前建议备份：
  `sudo tar -C /var/lib -czf ~/qq-bridge-state-$(date +%F).tgz qq-bridge`。
- 回滚：`git checkout <上一个 tag/commit>` + `npm ci` + 重启；状态文件向后兼容
  （读不动时会降级为只读，不会用空值覆盖，见 `loadState`）。
- **旧 Windows 线上目录的 watchdog 不适用于服务器版**：`C:\qq-bridge\watchdog.mjs` 会检查
  `bridge.js` 里的 7 个补丁标记（`[[AGENT]]` 等），缺一个就用 `bridge.golden.js` 回滚。
  服务器版没有那个 watchdog；但如果你把服务器上的 `bridge.js` 复制回旧 Windows 线上目录，
  必须先按 [RULES.md](../../RULES.md) 补齐这些标记，并用
  `node scripts/check-bridge-marks.mjs <bridge.js>` 检查通过，否则会被整份回滚。

---

## 十、安全清单

- [ ] 桥接用专用非 root 用户运行；`state/` 0700、`config.json` 0600。
- [ ] 控制台只走 SSH 隧道，不把 3100 暴露到公网（它有改配置、发消息、读聊天记录的权限）。
- [ ] SnowLuma 的 HTTP/WS 端口只对服务器放行（私网/VPN/安全组），不要在公网裸奔：
      OneBot 的 accessToken 就是 QQ 账号的收发控制权。
- [ ] `config.json` 里的 `consoleToken` 使用足够长的随机值（或让桥接自动生成）。
- [ ] DSH 的 `dsh.baseUrl` 保持回环；要连远程 DSH 时显式设 `dsh.allowRemote: true` 并接受
      启动 token 的维护成本。
- [ ] 不把真实 `config.json`、`state/`、SnowLuma 配置提交进仓库（`.gitignore` 已排除，
      `node scripts/privacy-scan.mjs` 可在发布前再扫一遍）。

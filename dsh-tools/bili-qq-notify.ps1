param(
    [Parameter(Mandatory = $true)][string]$B64,
    [string]$UserId = '2372525666'
)
# 由本地 B 站私信同步脚本调用：把一条文本当成 QQ 私聊发给管理员。
# 文本以 base64(UTF-8) 传入，避免 SSH / 控制台编码问题。
$ErrorActionPreference = 'Stop'
$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($B64))
$cfg = Get-Content 'C:\qq-bridge\config.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$headers = @{ Authorization = 'Bearer ' + $cfg.snowluma.accessToken }
$payload = @{ user_id = [int64]$UserId; message = $text; auto_escape = $true }
$json = $payload | ConvertTo-Json -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
$r = Invoke-RestMethod -Uri ($cfg.snowluma.httpUrl + '/send_private_msg') -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 25
if ($r.retcode -ne 0) {
    Write-Error ("send failed: " + ($r | ConvertTo-Json -Compress))
    exit 1
}
Write-Output ("ok msg_id=" + $r.data.message_id)
exit 0

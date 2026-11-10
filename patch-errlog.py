# -*- coding: utf-8 -*-
"""增强 agent 错误日志：把上游错误的 name/code/cause/details 一起记下来。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()

old = """                const msg = ended.reason.error?.message ?? '未知错误';
                const safeMsg = shouldAuditKey(key) && SENSITIVE_RE.test(msg) ? '（含敏感信息，已隐藏）' : msg.slice(0, 500);
                // 以前这里只发 QQ、不写日志：出问题时 bridge.log 里什么都没有，排查只能靠猜（PR #24）。
                log(`⚠️ agent 处理出错 (${key})：${safeMsg}`);"""

new = """                const errObj = ended.reason.error;
                const msg = errObj?.message ?? '未知错误';
                const safeMsg = shouldAuditKey(key) && SENSITIVE_RE.test(msg) ? '（含敏感信息，已隐藏）' : msg.slice(0, 500);
                // 只有 message 时，上游 4xx/5xx 的真实原因（状态码、响应体片段）全都丢了，
                // 排查只能靠猜。这里把 code/status/cause/details 也拼进日志（同样过敏感信息过滤）。
                let extra = '';
                try {
                  const bits = [
                    errObj?.name && errObj.name !== 'Error' ? `name=${errObj.name}` : '',
                    errObj?.code ? `code=${errObj.code}` : '',
                    errObj?.status ? `status=${errObj.status}` : '',
                    errObj?.statusCode ? `statusCode=${errObj.statusCode}` : '',
                    errObj?.cause?.message ? `cause=${errObj.cause.message}` : '',
                    errObj?.details ? `details=${typeof errObj.details === 'string' ? errObj.details : JSON.stringify(errObj.details)}` : '',
                  ].filter(Boolean).join(' ');
                  if (bits) {
                    extra = shouldAuditKey(key) && SENSITIVE_RE.test(bits) ? ' 〔详情含敏感信息，已隐藏〕' : ` 〔${bits.slice(0, 400)}〕`;
                  }
                } catch {}
                // 以前这里只发 QQ、不写日志：出问题时 bridge.log 里什么都没有，排查只能靠猜（PR #24）。
                log(`⚠️ agent 处理出错 (${key})：${safeMsg}${extra}`);"""

if old not in src:
    print('ANCHOR_MISS')
    raise SystemExit(2)

src = src.replace(old, new, 1)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched error logging')

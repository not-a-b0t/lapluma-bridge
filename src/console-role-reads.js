// 仅在主控制台通过原有鉴权后调用。返回 true 表示已经响应，不自行决定权限。
export function handleRoleReadsV2(req, url, { sendJson, readRoleState, roleSummaries, ROLE_NAME_MAX, ROLE_CONTENT_MAX_BYTES, roleInjectMaxChars, validateRoleName, exists, roleFilePath, readRoleContent, roleWarnings, roleCharStats, roleSectionReport }) {
    if (req.method === 'GET' && url.pathname === '/api/roles') {
      const rs = readRoleState();
      const summaries = roleSummaries();
      sendJson({
        // roles 保持「人格名字符串数组」的既有契约（scripts/test-console.mjs 等调用方依赖它）；
        // 富信息放在 summaries 里，新老调用方互不影响。
        roles: summaries.map((role) => role.name),
        summaries,
        current: rs.role ?? null,
        limits: { nameMax: ROLE_NAME_MAX, contentMaxBytes: ROLE_CONTENT_MAX_BYTES, injectMaxChars: roleInjectMaxChars },
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/roles/content') {
      let name;
      try { name = validateRoleName(url.searchParams.get('name')); } catch (error) { sendJson({ ok: false, error: error.message }, 400); return true; }
      if (!exists(roleFilePath(name))) { sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return true; }
      const content = readRoleContent(name);
      sendJson({
        ok: true,
        name,
        content,
        chars: content.length,
        bytes: Buffer.byteLength(content, 'utf8'),
        warnings: roleWarnings(content),
        limits: { injectMaxChars: roleInjectMaxChars },
        stats: roleCharStats(content),
        // 每个小节在各模式下是否会被注入，供控制台预览「这条规则到底生不生效」
        sections: { v1: roleSectionReport(content, 'v1'), v2: roleSectionReport(content, 'v2') },
      });
      return true;
    }
  return false;
}

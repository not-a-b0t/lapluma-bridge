import { NodeApiClient, unwrap, discoverDshLaunchToken } from './src/dsh-client.js';
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('./config.json', 'utf8'));
const api = new NodeApiClient('http://127.0.0.1:6792', undefined, {
  token: cfg.dsh?.authToken || discoverDshLaunchToken(),
  header: cfg.dsh?.authHeader,
  prefix: cfg.dsh?.authPrefix
});
try {
  const ws = unwrap(await api.workspace.create({ path: 'C:/qq-bridge/state/agents' }), 'workspace.create');
  const s = unwrap(await api.sessions.create({ workspaceId: ws.workspace.workspaceId, agentPreset: 'qq-chat-v2' }), 'session.create');
  console.log('PRESET_SESSION_OK', s.sessionId, s.agentPreset ?? '(no preset field)');
  try { await api.workspace.archiveSession({ sessionId: s.sessionId }); console.log('ARCHIVED', s.sessionId); } catch (e) { console.log('ARCHIVE_ERR', e?.message ?? e); }
} catch (e) {
  console.log('PRESET_SESSION_FAIL', e?.message ?? e);
}

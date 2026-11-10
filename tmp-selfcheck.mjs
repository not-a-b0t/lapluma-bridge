import { NodeApiClient, unwrap, discoverDshLaunchToken } from './src/dsh-client.js';
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('./config.json', 'utf8'));
const api = new NodeApiClient('http://127.0.0.1:6792', undefined, {
  token: cfg.dsh?.authToken || discoverDshLaunchToken(),
  header: cfg.dsh?.authHeader,
  prefix: cfg.dsh?.authPrefix
});
const desc = unwrap(await api.settings.describe({}), 'settings.describe');
const presets = desc?.presets ?? desc?.agentPresets ?? desc?.agents ?? null;
console.log('KEYS:', Object.keys(desc ?? {}).join(','));
console.log('PRESETS:', JSON.stringify(presets).slice(0, 3000));
console.log('RAW:', JSON.stringify(desc).slice(0, 1500));

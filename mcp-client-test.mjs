// 真实模拟 DSH 调用：以 MCP client 走 stdio 连 web-search-safe，调 web_fetch 抓 B 站短链。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: 'C:\\Program Files\\nodejs\\node.exe',
  args: ['C:\\qq-bridge\\src\\mcp-web-search-safe.js'],
  cwd: 'C:\\qq-bridge',
});

const client = new Client({ name: 'bili-check', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(', '));

for (const url of ['https://b23.tv/WZfuJ68']) {
  const t0 = Date.now();
  const res = await client.callTool({ name: 'web_fetch', arguments: { url } });
  const text = res?.content?.[0]?.text ?? '';
  console.log(`\n=== ${url} (${((Date.now() - t0) / 1000).toFixed(1)}s, ${text.length} chars) ===`);
  console.log(text.slice(0, 700));
}

await client.close();

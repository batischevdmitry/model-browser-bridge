import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const tool = JSON.parse(readFileSync(join(homedir(), '.pi/agent/firefox-bridge/tool.json'), 'utf8'));
const socketPath = join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'pi-firefox-bridge.sock');

function send(request: Record<string, unknown>): Promise<{text?: string; image?: string}> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.setTimeout(40000, () => socket.destroy(new Error('Firefox не ответил вовремя.')));
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (!buffer.endsWith('\n')) return;
      socket.end();
      try {
        const response = JSON.parse(buffer);
        if (response.error) reject(new Error(response.error));
        else resolve(response.result);
      } catch (error) {
        reject(error);
      }
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code || '')) {
        reject(new Error('Firefox не подключён. Проверьте, что Firefox запущен, а подписанное дополнение Model Browser Bridge включено в about:addons.'));
      } else reject(error);
    });
    socket.on('end', () => reject(new Error('Соединение с Firefox закрыто.')));
  });
}

export default function(pi: ExtensionAPI) {
  const session = randomUUID();
  let used = false;

  pi.on('session_shutdown', async () => {
    if (used) await send({session, client: 'Pi', action: 'close_all'}).catch(() => {});
  });

  pi.registerTool({
    name: 'firefox',
    label: 'Firefox',
    description: tool.description,
    parameters: Type.Unsafe<Record<string, unknown>>(tool.inputSchema),
    async execute(_id, args) {
      used = true;
      const result = await send({...args, bridge_version: '2.2.0', session, client: 'Pi'});
      if (result.image) {
        return {content: [{type: 'image' as const, mimeType: 'image/jpeg', data: result.image}, {type: 'text' as const, text: result.text || ''}], details: {}};
      }
      return {content: [{type: 'text' as const, text: result.text || ''}], details: {}};
    }
  });
}

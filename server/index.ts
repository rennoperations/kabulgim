import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RoomManager } from './RoomManager.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

export interface KabulServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  manager: RoomManager;
  close: () => Promise<void>;
}

export function createKabulServer(options: { instantTimers?: boolean } = {}): KabulServerHandle {
  const manager = new RoomManager({ instantTimers: options.instantTimers });
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const distDir = path.join(rootDir, 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));

  const server = http.createServer((req, res) => {
    const reqUrl = req.url?.split('?')[0] ?? '/';
    if (reqUrl === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', rooms: manager.getRoomCount() }));
      return;
    }

    if (hasDist) {
      const targetRel = reqUrl === '/' ? 'index.html' : reqUrl.replace(/^\/+/, '');
      const resolved = path.resolve(distDir, targetRel);
      if (
        (resolved === distDir || resolved.startsWith(distDir + path.sep)) &&
        fs.existsSync(resolved) &&
        fs.statSync(resolved).isFile()
      ) {
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream'
        });
        fs.createReadStream(resolved).pipe(res);
        return;
      }
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('KABUL WebSocket Server running at /ws');
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  const aliveSockets = new WeakMap<object, boolean>();

  wss.on('connection', (ws) => {
    aliveSockets.set(ws, true);

    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    ws.on('message', (data) => {
      manager.handleMessage(ws, data.toString());
    });

    ws.on('close', () => {
      manager.handleDisconnect(ws);
    });

    ws.on('error', () => {
      manager.handleDisconnect(ws);
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveSockets.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveSockets.set(client, false);
      client.ping();
    }
  }, 25000);

  return {
    server,
    wss,
    manager,
    close: async () => {
      clearInterval(heartbeat);
      for (const client of wss.clients) {
        client.close();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

const isEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  const port = Number(process.env.PORT) || 8787;
  const handle = createKabulServer();
  handle.server.listen(port, '0.0.0.0', () => {
    console.log(`KABUL server listening on http://0.0.0.0:${port} (ws path /ws)`);
  });
}

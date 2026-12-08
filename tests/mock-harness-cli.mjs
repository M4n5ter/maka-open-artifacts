import fs from 'node:fs';
import http from 'node:http';
import readline from 'node:readline';

let helloParams = null;
let subscribed = false;
const attached = [];
const toolCalls = [];
const shellCommands = [];
const returnedInboxes = [];
const sampleDeltas = [];

let nextDaemonRpcId = 1;
const pendingDaemonCalls = new Map();

const artifacts = [
  {
    id: 'art-1',
    url: 'open-artifacts://artifact/art-1',
    title: 'Architecture Board',
    type: 'canvas',
    root: '/tmp/workspace-a',
    view_url: 'http://127.0.0.1:4800/a/art-1',
    updatedAt: '2026-12-07T00:00:00.000Z',
  },
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function callAdapter(method, params, timeoutMs = 15000) {
  const id = 'd' + nextDaemonRpcId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingDaemonCalls.delete(id);
      reject(new Error('timeout waiting for adapter reply to ' + method));
    }, timeoutMs);
    pendingDaemonCalls.set(id, { resolve, reject, timer });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pendingDaemonCalls.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingDaemonCalls.delete(msg.id);
    entry.resolve({ result: msg.result, error: msg.error });
    return;
  }

  if (msg.method === 'sample.delta') {
    sampleDeltas.push(msg.params);
    return;
  }

  if (msg.id === undefined) return;
  const { id, method, params = {} } = msg;

  if (method === 'hello') {
    helloParams = params;
    send({ jsonrpc: '2.0', method: 'bridge.state', params: { state: 'connected' } });
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocol: 1,
        daemon: '0.16.1-mock',
        connection: 'mock-conn-1',
        features: [
          'hello.profile',
          'view.open',
          'shell.command',
          'shell.event',
          'inbox.return',
          'session.start',
          'session.models',
        ],
      },
    });
    return;
  }

  if (method === 'subscribe') {
    subscribed = Boolean(params.on);
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }

  if (method === 'tools.list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'Artifact',
            description: 'Create and manage artifacts',
            inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
          },
          {
            name: 'ArtifactData',
            description: 'Read and write artifact data',
            inputSchema: { type: 'object' },
          },
          {
            name: 'ArtifactComments',
            description: 'Manage artifact comments',
            inputSchema: { type: 'object' },
          },
        ],
      },
    });
    return;
  }

  if (method === 'session.attach') {
    attached.push(params);
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }

  if (method === 'tools.call') {
    toolCalls.push(params);
    const args = params.arguments || {};
    if (params.name === 'Artifact' && args.action === 'list') {
      const scoped = args.scope === 'all' ? artifacts : [];
      send({ jsonrpc: '2.0', id, result: { artifacts: scoped, total: scoped.length } });
      return;
    }
    if (params.name === 'Artifact' && args.action === 'types') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          types: [{ id: 'canvas', title: 'Canvas', source: 'builtin', remote: false }],
        },
      });
      return;
    }
    if (args.forceError) {
      send({
        jsonrpc: '2.0',
        id,
        result: { error: { code: 'not_found', message: 'artifact does not exist' } },
      });
      return;
    }
    if (args.returnImage) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            { type: 'text', text: 'Rendered preview' },
            {
              type: 'image',
              data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
              mimeType: 'image/png',
              detail: 'high',
            },
          ],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        ok: true,
        echo: params,
        title: '你好 Artifact',
      },
    });
    return;
  }

  if (method === 'view.open') {
    const art = artifacts.find((a) => a.url === params.url) || artifacts[0];
    send({
      jsonrpc: '2.0',
      id,
      result: {
        url: params.url,
        view_url: art.view_url,
        embed_url: art.view_url + '?ticket=v-ticket-1',
        view: 'v-ticket-1',
        title: art.title,
      },
    });
    return;
  }

  if (method === 'shell.command') {
    shellCommands.push(params);
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }

  if (method === 'inbox.return') {
    returnedInboxes.push(params);
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }

  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method: ' + method } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  try {
    handleMessage(JSON.parse(line));
  } catch (err) {
    process.stderr.write('parse error: ' + String(err) + '\n');
  }
});
rl.on('close', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 200).unref();
});

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};

  res.setHeader('content-type', 'application/json');
  try {
    if (req.url === '/state') {
      res.end(
        JSON.stringify({
          pid: process.pid,
          helloParams,
          subscribed,
          attached,
          toolCalls,
          shellCommands,
          returnedInboxes,
          sampleDeltas,
          pendingDaemonCalls: pendingDaemonCalls.size,
        }),
      );
      return;
    }
    if (req.url === '/call') {
      const reply = await callAdapter(body.method, body.params, body.timeoutMs || 15000);
      res.end(JSON.stringify(reply));
      return;
    }
    if (req.url === '/notify') {
      send({ jsonrpc: '2.0', method: body.method, params: body.params });
      res.end(JSON.stringify({ sent: true }));
      return;
    }
    if (req.url === '/start-call') {
      const id = 'd' + nextDaemonRpcId++;
      let settled = false;
      let reply = null;
      const timer = setTimeout(() => {
        pendingDaemonCalls.delete(id);
      }, 15000);
      pendingDaemonCalls.set(id, {
        resolve: (v) => {
          settled = true;
          reply = v;
        },
        reject: () => {},
        timer,
      });
      send({ jsonrpc: '2.0', id, method: body.method, params: body.params });
      res.end(JSON.stringify({ rpcId: id, settled, reply }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  } catch (err) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(err && err.message ? err.message : err) }));
  }
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const controlFile = process.env.MOCK_CONTROL_FILE;
  if (controlFile) {
    fs.writeFileSync(
      controlFile,
      JSON.stringify({ url: 'http://127.0.0.1:' + addr.port, pid: process.pid }),
      'utf8',
    );
  }
});

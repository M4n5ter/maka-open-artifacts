import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRIDGE_CONTRACT, DAEMON_CONTRACT } from '../src/contracts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MAKA_BIN = process.env.MAKA_BIN || 'maka';
const BUNDLE_PATH = path.join(ROOT, 'dist', 'plugin.maka-plugin');
const MOCK_CLI_PATH = path.join(ROOT, 'tests', 'mock-harness-cli.mjs');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(50);
  }
  throw new Error('Timed out waiting for ' + label + (lastErr ? ': ' + lastErr.message : ''));
}

async function jsonPost(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' from ' + url + ': ' + text);
  return JSON.parse(text);
}

function buildTestHarnessPackage(dir, controlUrl, agentContract, toolProviderContract) {
  fs.mkdirSync(dir, { recursive: true });

  const mockAgentModule = `
const AGENT_CONTRACT = ${JSON.stringify(agentContract)};
const CONTROL_URL = ${JSON.stringify(controlUrl)};

let hostRef = null;
let createdSeq = 0;

async function report(event, payload) {
  await hostRef.invoke({
    operation: 'fetch',
    url: CONTROL_URL + '/agent-event',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, payload }),
  }).catch(() => {});
}

export async function activate(_config, host) {
  hostRef = host;
  return {
    agent: {
      contract: AGENT_CONTRACT,
      service: ['agentService'],
    },
  };
}

export async function close() {}

export const agentService = {
  ...Object.fromEntries(Object.keys(AGENT_CONTRACT.interface.methods).map((m) => [m, async () => { throw new Error("unimplemented mock method: " + m); }])),
  async models() {
    await report('models', {});
    return {
      kind: 'ready',
      revision: 'rev-1',
      refreshing: false,
      complete: true,
      next: null,
      choices: [
        {
          selection: {
            kind: 'model',
            connectionId: 'conn-primary',
            modelId: 'claude-sonnet-4',
            thinkingLevel: 'medium',
          },
          sourceName: 'Anthropic',
          label: 'Claude Sonnet 4',
          thinkingLevels: ['low', 'medium', 'high'],
          defaultThinkingLevel: 'medium',
        },
      ],
    };
  },

  async sessionCreate(input) {
    createdSeq += 1;
    await report('sessionCreate', input);
    const id = 'maka-sess-' + createdSeq;
    const workspacePath = input && input.workspace && input.workspace.path ? input.workspace.path : null;
    return {
      kind: 'created',
      session: {
        kind: 'agent',
        parentSessionId: null,
        branch: null,
        dataSource: {"stateDomain":"0000000000000000000000000000000000000000000000000000000000000000","deployment":"00000000-0000-4000-8000-000000000003","namespace":["00000000-0000-4000-8000-000000000002"]},
        permissions: { access: 'workspace_write', requestPermissions: false },
        boundaryRevision: 1,
        binding: { id: '00000000-0000-4000-8000-000000000001', permissionEpoch: 1 },
        id,
        title: input.title,
        labels: [],
        workspace: { path: workspacePath || '/tmp/default-ws' },
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        pinned: false,
        hasUnread: false,
        hasSystemPrompt: false,
        tailMessageId: null,
        activity: 'idle',
      },
    };
  },

  async sessionSend(input) {
    await report('sessionSend', input);
    if (input.message && input.message.includes('FORCE_REJECT')) {
      return {
        kind: 'rejected',
        sessionId: input.sessionId,
        reason: 'model_unavailable',
        skills: null,
      };
    }
    if (input.message && input.message.includes('ACTIVE_TURN')) {
      return {
        kind: 'queued',
        sessionId: input.sessionId,
        messageId: 'msg-queued-1',
        revision: 2,
      };
    }
    return {
      kind: 'started',
      sessionId: input.sessionId,
      runId: 'run-1',
      messageId: 'msg-1',
    };
  },

  async sample(input, _obs, context) {
    await report('sampleStart', input);
    const firstMsg = input && Array.isArray(input.messages) && input.messages[0] ? input.messages[0].content : '';
    if (firstMsg.includes('SLOW_CANCEL')) {
      await context.invoke({ operation: 'emit', value: { text: 'part-1 ' } });
      await report('sampleSlowEmitted', {});
      for (let i = 0; i < 40; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        try {
          await context.invoke({ operation: 'emit', value: { text: '' } });
        } catch {
          await report('sampleSlowCancelled', {});
          throw new Error('cancelled');
        }
      }
      await context.invoke({ operation: 'emit', value: { text: 'should-not-arrive' } });
      return {
        modelId: 'claude-sonnet-4',
        text: 'part-1 should-not-arrive',
        finishReason: 'stop',
        usage: { input_tokens: 10, output_tokens: 10 },
        durationMs: 4000,
      };
    }

    await context.invoke({ operation: 'emit', value: { text: 'Hello ' } });
    await context.invoke({ operation: 'emit', value: { text: 'world!' } });
    return {
      modelId: 'claude-sonnet-4',
      text: 'Hello world!',
      finishReason: 'stop',
      usage: { input_tokens: 42, output_tokens: 17 },
      durationMs: 55,
    };
  },
};
`;

  const driverModule = `
const CONTROL_URL = ${JSON.stringify(controlUrl)};
const DRIVER_CONTRACT = {
  name: 'test.Driver',
  version: 1,
  transport: 'remote',
  interface: { kind: 'service', methods: { ping: { mode: 'query', input: { type: 'object' }, output: { type: 'object' }, resources: {} } } },
};

let hostRef = null;
let closed = false;
let uiSubId = null;

async function post(pathname, payload) {
  const res = await hostRef.invoke({
    operation: 'fetch',
    url: CONTROL_URL + pathname,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.body ? JSON.parse(res.body) : null;
}

async function pumpUiEvents() {
  try {
    const sub = await hostRef.invoke({
      operation: 'subscribe',
      import: 'daemon',
      method: 'uiEvents',
      input: {},
    });
    uiSubId = sub.subscriptionId;
    while (!closed) {
      const step = await hostRef.invoke({
        operation: 'subscriptionNext',
        subscriptionId: uiSubId,
      });
      if (!step || step.done) break;
      if (step.value && step.value.kind !== 'heartbeat') {
        await post('/ui-event', step.value).catch(() => {});
      }
    }
  } catch {
    // Closing.
  }
}

async function executeCommand(cmd) {
  if (cmd.op === 'call') {
    return await hostRef.invoke({
      operation: 'call',
      import: cmd.import,
      method: cmd.method,
      input: cmd.input,
    });
  }
  if (cmd.op === 'mutate') {
    return await hostRef.invoke({
      operation: 'mutate',
      import: cmd.import,
      method: cmd.method,
      input: cmd.input,
      operationId: crypto.randomUUID(),
    });
  }
  throw new Error('Unknown driver command: ' + cmd.op);
}

async function pollLoop() {
  while (!closed) {
    try {
      const cmd = await post('/driver-poll', {});
      if (cmd && cmd.id) {
        try {
          const value = await executeCommand(cmd);
          await post('/driver-result', { id: cmd.id, ok: true, value });
        } catch (err) {
          await post('/driver-result', {
            id: cmd.id,
            ok: false,
            error: String(err && err.message ? err.message : err),
          });
        }
      }
    } catch {
      if (!closed) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
}

export async function activate(_config, host) {
  hostRef = host;
  closed = false;
  pumpUiEvents();
  pollLoop();
  return {
    driver: {
      contract: DRIVER_CONTRACT,
      service: ['driverService'],
    },
  };
}

export async function close() {
  closed = true;
  if (uiSubId !== null && hostRef !== null) {
    const id = uiSubId;
    uiSubId = null;
    await hostRef.invoke({ operation: 'subscriptionClose', subscriptionId: id }).catch(() => {});
  }
}

export const driverService = { async ping() { return { ok: true }; } };
`;

  fs.writeFileSync(path.join(dir, 'mock-agent.mjs'), mockAgentModule, 'utf8');
  fs.writeFileSync(path.join(dir, 'driver.mjs'), driverModule, 'utf8');

  const manifest = {
    schemaVersion: 1,
    id: 'test.open-artifacts-harness',
    displayName: 'Open Artifacts E2E Harness',
    description: 'Ephemeral test-only mock agent and driver',
    application: {
      hosts: {
        agent: {
          implementation: { kind: 'javascript', module: 'mock-agent.mjs', realm: 'dedicated' },
          configuration: { type: 'object', additionalProperties: false },
          imports: {},
          exports: {
            agent: { contract: agentContract, availability: 'required' },
          },
        },
        driver: {
          implementation: { kind: 'javascript', module: 'driver.mjs', realm: 'dedicated' },
          configuration: { type: 'object', additionalProperties: false },
          imports: {
            tools: { contract: toolProviderContract, cardinality: { kind: 'one' } },
            daemon: { contract: DAEMON_CONTRACT, cardinality: { kind: 'one' } },
            bridge: { contract: BRIDGE_CONTRACT, cardinality: { kind: 'one' } },
          },
          exports: {
            driver: {
              contract: {
                name: 'test.Driver',
                version: 1,
                transport: 'remote',
                interface: { kind: 'service', methods: { ping: { mode: 'query', input: { type: 'object' }, output: { type: 'object' }, resources: {} } } },
              },
              availability: 'required',
            },
          },
        },
      },
    },
  };
  fs.writeFileSync(path.join(dir, 'maka.extension.json'), JSON.stringify(manifest), 'utf8');
}

function unwrapReceipt(reply) {
  assert.equal(reply.receipt.kind, 'recorded');
  assert.equal(reply.receipt.outcome.kind, 'returned');
  assert.equal(reply.receipt.outcome.result.kind, 'success');
  return reply.receipt.outcome.result.value;
}

test('full Maka Host runtime e2e: tools, wake, models, session.start, sample streaming + cancel, host.open, clean teardown', async () => {
  assert.ok(fs.existsSync(BUNDLE_PATH), 'Run npm run build before test:e2e');

  // Verify v0.3.0 manifest narrowing, least-privilege subsets, and bundled skill packaging.
  const builtManifestRaw = fs.readFileSync(path.join(ROOT, 'maka.extension.json'), 'utf8');
  assert.ok(
    Buffer.byteLength(builtManifestRaw, 'utf8') < 64 * 1024,
    'narrowed manifest should stay well under 64 KiB',
  );
  const builtManifest = JSON.parse(builtManifestRaw);
  assert.deepEqual(builtManifest.skills, ['skills/open-artifacts']);
  assert.ok(
    fs.existsSync(path.join(ROOT, 'dist', 'pkg', 'skills', 'open-artifacts', 'SKILL.md')),
    'bundled SKILL.md must be packaged into dist/pkg',
  );
  assert.deepEqual(
    Object.keys(builtManifest.application.hosts.bridge.imports.agent.contract.interface.methods),
    ['models', 'sample', 'sessionCreate', 'sessionSend'],
  );
  assert.deepEqual(
    Object.keys(builtManifest.application.hosts.bridge.imports.daemon.contract.interface.methods),
    ['bridgeEvents', 'replyRpc', 'sendSampleDelta', 'returnInbox'],
  );
  assert.deepEqual(
    Object.keys(builtManifest.application.ui.imports.daemon.contract.interface.methods),
    ['listArtifacts', 'openView', 'uiEvents', 'reportUiCap', 'replyOpen', 'shellCommand'],
  );

  const schemaCatalog = JSON.parse(
    execFileSync(MAKA_BIN, ['application', 'schema'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
  );
  const agentContract = schemaCatalog.contracts.agent;
  const toolProviderContract = schemaCatalog.contracts.toolProvider;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maka-oa-e2e-'));
  const stateRoot = path.join(tmpDir, 'root');
  const harnessDir = path.join(tmpDir, 'test-harness');
  const mockControlFile = path.join(tmpDir, 'mock-control.json');
  const compositionFile = path.join(tmpDir, 'composition.json');
  const endpointsFile = path.join(tmpDir, 'endpoints.json');
  fs.mkdirSync(stateRoot, { recursive: true });
  const driverKey = crypto.randomUUID();
  fs.writeFileSync(endpointsFile, JSON.stringify({ bridge: { consumer: [driverKey], import: 'bridge', grant: { methods: ['status'], recovery: false } } }), 'utf8');

  // Coordination HTTP server shared between Node test runner and Host JS driver/mock-agent.
  const agentEvents = [];
  const uiEvents = [];
  const driverQueue = [];
  let driverWaiter = null;
  const driverPending = new Map();
  let nextDriverCmdId = 1;

  function sendDriverCommand(cmd) {
    const id = 'cmd-' + nextDriverCmdId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { driverPending.delete(id); reject(new Error('driver command timed out: ' + JSON.stringify(cmd))); }, 10000);
      driverPending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      const item = { id, ...cmd };
      if (driverWaiter) {
        const w = driverWaiter;
        driverWaiter = null;
        w(item);
      } else {
        driverQueue.push(item);
      }
    });
  }

  const controlServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    res.setHeader('content-type', 'application/json');

    if (req.url === '/agent-event') {
      agentEvents.push(body);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/ui-event') {
      uiEvents.push(body);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/driver-result') {
      const entry = driverPending.get(body.id);
      if (entry) {
        driverPending.delete(body.id);
        if (body.ok) entry.resolve(body.value);
        else entry.reject(new Error(body.error));
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/driver-poll') {
      if (driverQueue.length > 0) {
        res.end(JSON.stringify(driverQueue.shift()));
        return;
      }
      const cmd = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (driverWaiter === onCmd) driverWaiter = null;
          resolve(null);
        }, 500);
        const onCmd = (c) => {
          clearTimeout(timer);
          resolve(c);
        };
        driverWaiter = onCmd;
      });
      res.end(JSON.stringify(cmd));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise((resolve) => controlServer.listen(0, '127.0.0.1', resolve));
  const controlUrl = 'http://127.0.0.1:' + controlServer.address().port;

  let serveProc = null;
  let mockDaemonPid = null;
  let stderrBuf = '';

  try {
    buildTestHarnessPackage(harnessDir, controlUrl, agentContract, toolProviderContract);

    const pluginRef = JSON.parse(
      execFileSync(MAKA_BIN, ['application', 'inspect-package', '--package', BUNDLE_PATH], {
        encoding: 'utf8',
      }),
    );
    const harnessRef = JSON.parse(
      execFileSync(MAKA_BIN, ['application', 'inspect-package', '--package', harnessDir], {
        encoding: 'utf8',
      }),
    );

    const deploymentId = crypto.randomUUID();
    const composition = {
      instances: {
        'mock-agent': {
          key: crypto.randomUUID(),
          package: { source: 'pinned', package: harnessRef },
          usePackage: { hostEntry: 'agent' },
        },
        'open-artifacts-tools': {
          key: crypto.randomUUID(),
          package: { source: 'pinned', package: pluginRef },
          usePackage: { hostEntry: 'tools' },
          configuration: {
            values: {
              cliPath: MOCK_CLI_PATH,
              agentName: 'Maka',
              openPolicy: 'auto',
              env: {
                MOCK_CONTROL_FILE: mockControlFile,
              },
            },
          },
        },
        'open-artifacts-bridge': {
          key: crypto.randomUUID(),
          package: { source: 'pinned', package: pluginRef },
          usePackage: { hostEntry: 'bridge' },
          configuration: {
            values: {
              defaultWorkspace: '/tmp/default-ws',
            },
          },
          bindings: {
            agent: [{ kind: 'instance', path: ['mock-agent'], export: 'agent' }],
            daemon: [{ kind: 'instance', path: ['open-artifacts-tools'], export: 'daemon' }],
          },
        },
        'open-artifacts-ui': {
          key: crypto.randomUUID(),
          package: { source: 'pinned', package: pluginRef },
          usePackage: 'ui',
          bindings: {
            daemon: [{ kind: 'instance', path: ['open-artifacts-tools'], export: 'daemon' }],
          },
        },
        driver: {
          key: driverKey,
          package: { source: 'pinned', package: harnessRef },
          usePackage: { hostEntry: 'driver' },
          bindings: {
            tools: [{ kind: 'instance', path: ['open-artifacts-tools'], export: 'tools' }],
            daemon: [{ kind: 'instance', path: ['open-artifacts-tools'], export: 'daemon' }],
            bridge: [{ kind: 'instance', path: ['open-artifacts-bridge'], export: 'bridge' }],
          },
        },
      },
    };
    fs.writeFileSync(compositionFile, JSON.stringify(composition), 'utf8');

    // 1. Verify full acyclic DAG via maka application check
    execFileSync(
      MAKA_BIN,
      [
        'application',
        'check',
        '--input',
        compositionFile,
        '--package',
        BUNDLE_PATH,
        '--package',
        harnessDir,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );

    // 1b. Initialize isolated temp State Root
    execFileSync(MAKA_BIN, ['host', 'init', '--root', stateRoot], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

    // 2. Commit deployment to isolated temp State Root
    execFileSync(
      MAKA_BIN,
      [
        'application',
        'commit',
        '--root',
        stateRoot,
        '--deployment',
        deploymentId,
        '--expected-revision',
        '0',
        '--input',
        compositionFile,
        '--package',
        BUNDLE_PATH,
        '--package',
        harnessDir,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );

    // 3. Boot real Maka Host serving this deployment
    stderrBuf = '';
    let readyLine = null;
    serveProc = spawn(
      MAKA_BIN,
      [
        'application',
        'serve',
        '--root',
        stateRoot,
        '--deployment',
        deploymentId,
        '--endpoints',
        endpointsFile,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    serveProc.stdout.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.kind === 'ready') readyLine = parsed;
          } catch {}
        }
      }
    });
    serveProc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    const readyDeadline = Date.now() + 20000; while (!readyLine) { if (serveProc.exitCode !== null) { const m = /Host diagnostics:\s*(\S+)/.exec(stderrBuf); const diag = m && fs.existsSync(m[1]) ? fs.readFileSync(m[1], 'utf8') : ''; throw new Error('maka serve exited ' + serveProc.exitCode + ': ' + stderrBuf + ' | DIAG: ' + diag); } if (Date.now() > readyDeadline) throw new Error('Timed out waiting for maka serve ready: ' + stderrBuf); await sleep(50); }

    // Wait for mock-harness-cli.mjs spawned by hosts.tools to come online and handshake
    const mockInfo = await waitFor(() => {
      if (!fs.existsSync(mockControlFile)) return null;
      return JSON.parse(fs.readFileSync(mockControlFile, 'utf8'));
    }, 'mock-harness-cli control file');
    mockDaemonPid = mockInfo.pid;
    const mockUrl = mockInfo.url;

    const initialState = await waitFor(async () => {
      const st = await jsonPost(mockUrl + '/state');
      return st.helloParams && st.subscribed ? st : null;
    }, 'hello and subscribe handshake');

    assert.equal(initialState.helloParams.harness, 'maka');
    assert.equal('token' in initialState.helloParams, false);
    assert.equal(initialState.helloParams.caps.tools, 'native');
    assert.equal(initialState.helloParams.caps.open.remote, 'deny');
    assert.equal(initialState.helloParams.caps.sample.stream, true);
    assert.equal(initialState.helloParams.caps.sessions.models, true);

    // Wait for hosts.bridge to subscribe to daemon.bridgeEvents
    await waitFor(async () => {
      const bStatus = await sendDriverCommand({
        op: 'call',
        import: 'bridge',
        method: 'status',
        input: {},
      });
      return bStatus && bStatus.daemonState === 'connected' ? bStatus : null;
    }, 'bridge host connected', 15000);

    // 4. Verify ToolProvider@1 listTools + callTool (with lazy session.attach & error unwrapping)
    const listed = await sendDriverCommand({
      op: 'call',
      import: 'tools',
      method: 'listTools',
      input: {},
    });
    assert.deepEqual(
      listed.tools.map((t) => t.name),
      ['Artifact', 'ArtifactData', 'ArtifactComments'],
    );
    assert.deepEqual(
      listed.tools.map((t) => t.parallel),
      [false, false, false],
    );

    const imgReply = await sendDriverCommand({
      op: 'mutate',
      import: 'tools',
      method: 'callTool',
      input: {
        name: 'Artifact',
        arguments: { action: 'call', name: 'preview', returnImage: true },
        sessionId: 'sess-alpha',
        workspacePath: '/tmp/ws-alpha',
      },
    });
    const imgOut = unwrapReceipt(imgReply);
    assert.equal(imgOut.isError, false);
    assert.deepEqual(imgOut.content, { content: [{ type: 'text', text: 'Rendered preview' }] });
    assert.equal(imgOut.images.length, 1);
    assert.equal(imgOut.images[0].mimeType, 'image/png');
    assert.equal(imgOut.images[0].detail, 'high');

    const callReply = await sendDriverCommand({
      op: 'mutate',
      import: 'tools',
      method: 'callTool',
      input: {
        name: 'Artifact',
        arguments: { action: 'create', type: 'canvas' },
        sessionId: 'sess-alpha',
        workspacePath: '/tmp/ws-alpha',
      },
    });
    const callOut = unwrapReceipt(callReply);
    assert.equal(callOut.isError, false);
    assert.equal(callOut.content.title, '你好 Artifact');

    const errReply = await sendDriverCommand({
      op: 'mutate',
      import: 'tools',
      method: 'callTool',
      input: {
        name: 'Artifact',
        arguments: { action: 'get', forceError: true },
        sessionId: 'sess-alpha',
        workspacePath: '/tmp/ws-alpha',
      },
    });
    const errOut = unwrapReceipt(errReply);
    assert.equal(errOut.isError, true);
    assert.equal(errOut.content.error.code, 'not_found');

    const afterToolsState = await jsonPost(mockUrl + '/state');
    assert.equal(afterToolsState.attached.length, 1);
    assert.deepEqual(afterToolsState.attached[0], {
      session: 'sess-alpha',
      workspace: '/tmp/ws-alpha',
    });

    // 5. Verify daemon UI queries & view.open
    const listArt = await sendDriverCommand({
      op: 'call',
      import: 'daemon',
      method: 'listArtifacts',
      input: {},
    });
    assert.equal(listArt.artifacts.length, 1);
    assert.equal(listArt.artifacts[0].id, 'art-1');

    const viewRes = unwrapReceipt(
      await sendDriverCommand({
        op: 'mutate',
        import: 'daemon',
        method: 'openView',
        input: { url: 'art-1' },
      }),
    );
    assert.equal(viewRes.view, 'v-ticket-1');
    assert.ok(viewRes.embed_url.includes('ticket=v-ticket-1'));

    // 6. Verify host.open without WebView viewer -> { opened: false }
    const openNoViewer = await jsonPost(mockUrl + '/call', {
      method: 'host.open',
      params: {
        session: 'sess-alpha',
        url: 'open-artifacts://artifact/art-1',
        view_url: 'http://127.0.0.1:4800/a/art-1',
        embed_url: 'http://127.0.0.1:4800/a/art-1?ticket=v2',
        view: 'v2',
      },
    });
    assert.deepEqual(openNoViewer.result, { opened: false });

    // Register WebView viewer -> host.open emits uiEvent -> replyOpen(true) -> { opened: true }
    unwrapReceipt(
      await sendDriverCommand({
        op: 'mutate',
        import: 'daemon',
        method: 'reportUiCap',
        input: { viewerId: 'ui-stage-1', webview: true, active: true },
      }),
    );

    const openWithViewerPromise = jsonPost(mockUrl + '/call', {
      method: 'host.open',
      params: {
        session: 'sess-alpha',
        url: 'open-artifacts://artifact/art-1',
        view_url: 'http://127.0.0.1:4800/a/art-1',
        embed_url: 'http://127.0.0.1:4800/a/art-1?ticket=v3',
        view: 'v3',
      },
    });
    const hostOpenEv = await waitFor(
      () => uiEvents.find((e) => e.kind === 'host_open' && e.params?.view === 'v3'),
      'host_open uiEvent',
    );
    unwrapReceipt(
      await sendDriverCommand({
        op: 'mutate',
        import: 'daemon',
        method: 'replyOpen',
        input: { requestId: hostOpenEv.requestId, opened: true },
      }),
    );
    assert.deepEqual((await openWithViewerPromise).result, { opened: true });

    // Remote artifact must still be refused (remote: 'deny') even with WebView active
    const openRemote = await jsonPost(mockUrl + '/call', {
      method: 'host.open',
      params: {
        session: 'sess-alpha',
        url: 'open-artifacts://artifact/art-remote',
        view_url: 'http://127.0.0.1:4800/a/art-remote',
        remote: { type: 'remote-x', origins: ['https://remote.example'] },
      },
    });
    assert.deepEqual(openRemote.result, { opened: false });

    // 7. Verify wake.deliver -> agent.sessionSend (resumed & delivered)
    const wakeResumed = await jsonPost(mockUrl + '/call', {
      method: 'wake.deliver',
      params: {
        session: 'sess-alpha',
        workspace: '/tmp/ws-alpha',
        text: '[Artifact comment sent to agent]\nPlease refine section 2',
      },
    });
    assert.deepEqual(wakeResumed.result, { status: 'resumed', session: 'sess-alpha' });

    const wakeDelivered = await jsonPost(mockUrl + '/call', {
      method: 'wake.deliver',
      params: {
        session: 'sess-alpha',
        workspace: '/tmp/ws-alpha',
        text: '[Artifact edit request sent to agent]\nACTIVE_TURN update title',
      },
    });
    assert.deepEqual(wakeDelivered.result, { status: 'delivered', session: 'sess-alpha' });

    // 8. Verify bridge.reattached returns ONLY undelivered inbox items via inbox.return
    await jsonPost(mockUrl + '/notify', {
      method: 'bridge.reattached',
      params: {
        params: { session: 'sess-alpha', workspace: '/tmp/ws-alpha' },
        inbox: [{ text: 'Deliverable wake' }, { text: 'FORCE_REJECT wake' }],
      },
    });
    const reattachState = await waitFor(async () => {
      const st = await jsonPost(mockUrl + '/state');
      return st.returnedInboxes.length > 0 ? st : null;
    }, 'inbox.return for rejected wake');
    assert.equal(reattachState.returnedInboxes.length, 1);
    assert.equal(reattachState.returnedInboxes[0].session, 'sess-alpha');
    assert.deepEqual(reattachState.returnedInboxes[0].messages, [{ text: 'FORCE_REJECT wake' }]);

    // 9. Verify session.models & session.start with picked model + effort
    const modelsReply = await jsonPost(mockUrl + '/call', {
      method: 'session.models',
      params: {},
    });
    assert.equal(modelsReply.result.models.length, 1);
    const pickedModel = modelsReply.result.models[0];
    assert.equal(pickedModel.label, 'Claude Sonnet 4');
    assert.equal(pickedModel.group, 'Anthropic');

    const startReply = await jsonPost(mockUrl + '/call', {
      method: 'session.start',
      params: {
        text: 'Take over this artifact and fix the chart',
        artifact: {
          id: 'art-1',
          url: 'open-artifacts://artifact/art-1',
          title: 'Architecture Board',
          type: 'canvas',
          root: '/tmp/ws-started',
        },
        model: pickedModel.id,
        effort: 'high',
      },
    });
    assert.equal(startReply.result.started, true);
    assert.equal(startReply.result.session, 'maka-sess-1');
    assert.equal(startReply.result.workspace, '/tmp/ws-started');

    const createEv = agentEvents.find((e) => e.event === 'sessionCreate');
    assert.ok(createEv);
    assert.equal(createEv.payload.backend.modelId, 'claude-sonnet-4');
    assert.equal(createEv.payload.backend.thinkingLevel, 'high');
    assert.deepEqual(createEv.payload.workspace, { kind: 'directory', path: '/tmp/ws-started' });

    // 10. Verify sample.create streaming deltas + final mapped usage
    const sampleReply = await jsonPost(mockUrl + '/call', {
      method: 'sample.create',
      params: {
        id: 'smp-1',
        session: 'sess-alpha',
        artifactId: 'art-1',
        artifact: 'Architecture Board',
        system: 'Be concise',
        tier: 'inherit',
        maxOutputTokens: 200,
        turns: [{ role: 'user', content: 'Say hello' }],
      },
    });
    assert.deepEqual(sampleReply.result, {
      text: 'Hello world!',
      stop: 'end',
      model: 'claude-sonnet-4',
      usage: { input: 42, output: 17 },
    });
    const afterSampleState = await jsonPost(mockUrl + '/state');
    assert.deepEqual(
      afterSampleState.sampleDeltas.filter((d) => d.id === 'smp-1'),
      [
        { id: 'smp-1', text: 'Hello ' },
        { id: 'smp-1', text: 'world!' },
      ],
    );

    // 11. Verify sample.cancel aborts mid-stream without sending any reply
    await jsonPost(mockUrl + '/start-call', {
      method: 'sample.create',
      params: {
        id: 'smp-cancel-1',
        artifactId: 'art-1',
        artifact: 'Architecture Board',
        system: 'Slow',
        tier: 'quick',
        maxOutputTokens: 100,
        turns: [{ role: 'user', content: 'SLOW_CANCEL' }],
      },
    });
    await waitFor(
      () => agentEvents.find((e) => e.event === 'sampleSlowEmitted'),
      'slow sample first delta',
    );
    await jsonPost(mockUrl + '/notify', {
      method: 'sample.cancel',
      params: { id: 'smp-cancel-1' },
    });
    await sleep(300);
    const bridgeAfterCancel = await sendDriverCommand({
      op: 'call',
      import: 'bridge',
      method: 'status',
      input: {},
    });
    assert.equal(bridgeAfterCancel.activeSamples, 0);
    await waitFor(() => agentEvents.find((e) => e.event === 'sampleSlowCancelled'), 'mock-agent observed mutationCancel', 3000);
    const cancelState = await jsonPost(mockUrl + '/state');
    assert.equal(cancelState.sampleDeltas.some((d) => d.id === 'smp-cancel-1' && d.text === 'should-not-arrive'), false);

    // 12. Verify clean shutdown kills spawned child process (zero orphans)
    const exitPromise = new Promise((resolve) => serveProc.once('exit', resolve));
    serveProc.kill('SIGTERM');
    await Promise.race([exitPromise, sleep(8000)]);
    serveProc = null;

    await waitFor(() => {
      try {
        process.kill(mockDaemonPid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'mock-harness-cli process exit', 5000);
  } catch (err) { const m = /Host diagnostics:\s*(\S+)/.exec(stderrBuf); const diag = m && fs.existsSync(m[1]) ? fs.readFileSync(m[1], 'utf8') : ''; console.error('HOST_STDERR_LOG:\n' + diag); throw err; } finally {
    if (serveProc) {
      serveProc.kill('SIGKILL');
    }
    if (mockDaemonPid) {
      try {
        process.kill(mockDaemonPid, 'SIGKILL');
      } catch {}
    }
    controlServer.closeAllConnections?.();
    await new Promise((resolve) => controlServer.close(resolve));
    try {
      const markerPath = path.join(stateRoot, '.maka-storage-root.json');
      if (fs.existsSync(markerPath)) {
        const { rootId } = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        if (typeof rootId === 'string' && /^[0-9a-f]{64}$/.test(rootId)) {
          const home = os.homedir();
          const dirs = process.platform === 'darwin'
            ? [path.join(home, 'Library/Caches/Maka/runtime-hosts', rootId), path.join(home, 'Library/Application Support/Maka/state-root-owners', rootId)]
            : [path.join(home, '.cache/maka/runtime-hosts', rootId), path.join(home, '.local/share/Maka/state-root-owners', rootId)];
          for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
        }
      }
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

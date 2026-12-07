import { DAEMON_CONTRACT, TOOL_PROVIDER_CONTRACT } from './contracts.mjs';
import {
  FALLBACK_TOOL_DEFINITIONS,
  buildHelloParams,
  canonicalArtifactUrl,
  createLineParser,
  normalizeArtifactsList,
  normalizeToolDefinitions,
  resolveCliCandidates,
  unwrapToolCallResult,
} from './protocol.mjs';

const HEARTBEAT_MS = 1000;
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 15000;
const RPC_TIMEOUT_MS = 30000;
const OPEN_TIMEOUT_MS = 5000;
const LIST_TOOLS_WAIT_MS = 2000;

let hostRef = null;
let config = {};
let closed = false;

let processId = null;
let connectionGen = 0;
let bridgeState = 'disconnected';
let daemonVersion = null;
let daemonFeatures = [];
let activeCommandLabel = null;
let lastError = null;

let nextRpcId = 1;
const pendingCalls = new Map();
const pendingIncomingRpc = new Map();
const pendingOpenRequests = new Map();
const attachedSessions = new Map();
let cachedTools = null;

let connectPromise = null;
let reconnectTimer = null;
let reconnectDelayMs = INITIAL_RECONNECT_MS;

const bridgeSubscribers = new Set();
const uiSubscribers = new Set();
const uiViewers = new Map();

function getStatusSnapshot() {
  let hasWebViewViewer = false;
  for (const viewer of uiViewers.values()) {
    if (viewer.webview) {
      hasWebViewViewer = true;
      break;
    }
  }
  return {
    state: bridgeState,
    connected: bridgeState === 'connected' && processId !== null,
    daemonVersion,
    features: daemonFeatures,
    command: activeCommandLabel,
    lastError,
    openPolicy: config.openPolicy === 'browser' ? 'browser' : 'auto',
    hasWebViewViewer,
    viewerCount: uiViewers.size,
  };
}

function createSubscriber() {
  const queue = [];
  let wake = null;
  let ended = false;
  return {
    push(event) {
      if (ended) return;
      if (wake) {
        const resolve = wake;
        wake = null;
        resolve(event);
      } else {
        if (queue.length >= 256) {
          queue.shift();
        }
        queue.push(event);
      }
    },
    next(timeoutMs) {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      if (ended) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        let timer = null;
        const finish = (value) => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (wake === onEvent) {
            wake = null;
          }
          resolve(value);
        };
        const onEvent = (value) => finish(value);
        wake = onEvent;
        if (timeoutMs > 0) {
          timer = setTimeout(() => finish({ kind: 'heartbeat' }), timeoutMs);
        }
      });
    },
    close() {
      ended = true;
      if (wake) {
        const resolve = wake;
        wake = null;
        resolve(null);
      }
    },
  };
}

function broadcast(set, event) {
  for (const sub of set) {
    sub.push(event);
  }
}

function broadcastStatus() {
  const status = getStatusSnapshot();
  broadcast(uiSubscribers, { kind: 'status', status });
  broadcast(bridgeSubscribers, { kind: 'bridge_state', state: status.state, status });
}

function hasActiveWebViewViewer() {
  if (config.openPolicy === 'browser') return false;
  for (const viewer of uiViewers.values()) {
    if (viewer.webview) return true;
  }
  return false;
}

async function sendRaw(message) {
  if (processId === null || hostRef === null) {
    throw new Error('Open Artifacts bridge process is not running');
  }
  const line = JSON.stringify(message) + '\n';
  await hostRef.invoke({
    operation: 'processWrite',
    processId,
    data: line,
  });
}

function sendNotification(method, params) {
  return sendRaw({ jsonrpc: '2.0', method, params });
}

function sendRpcResult(id, result) {
  return sendRaw({ jsonrpc: '2.0', id, result });
}

function sendRpcError(id, code, message, data) {
  const error = data !== undefined ? { code, message, data } : { code, message };
  return sendRaw({ jsonrpc: '2.0', id, error });
}

function callDaemon(method, params = {}, timeoutMs = RPC_TIMEOUT_MS) {
  if (processId === null) {
    return Promise.reject(new Error('Open Artifacts daemon is not connected'));
  }
  const id = nextRpcId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error('Open Artifacts RPC timed out: ' + method));
    }, timeoutMs);
    pendingCalls.set(id, { resolve, reject, timer });
    sendRaw({ jsonrpc: '2.0', id, method, params }).catch((err) => {
      const entry = pendingCalls.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        pendingCalls.delete(id);
        reject(err);
      }
    });
  });
}

function rejectAllPending(reason) {
  const err = new Error(reason);
  for (const entry of pendingCalls.values()) {
    clearTimeout(entry.timer);
    entry.reject(err);
  }
  pendingCalls.clear();
  pendingIncomingRpc.clear();
  for (const entry of pendingOpenRequests.values()) {
    clearTimeout(entry.timer);
    entry.resolve(false);
  }
  pendingOpenRequests.clear();
}

function handleHostOpen(rpcId, params) {
  if (!hasActiveWebViewViewer() || (params && params.remote)) {
    sendRpcResult(rpcId, { opened: false }).catch(() => {});
    return;
  }
  const requestId = crypto.randomUUID();
  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingOpenRequests.delete(requestId);
      resolve(false);
    }, OPEN_TIMEOUT_MS);
    pendingOpenRequests.set(requestId, { resolve, timer });
  });
  broadcast(uiSubscribers, {
    kind: 'host_open',
    requestId,
    params: params || {},
  });
  promise
    .then((opened) => sendRpcResult(rpcId, { opened: Boolean(opened) }))
    .catch(() => {});
}

function handleDaemonMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pendingCalls.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingCalls.delete(msg.id);
    if (msg.error) {
      const message =
        typeof msg.error.message === 'string' ? msg.error.message : JSON.stringify(msg.error);
      const err = new Error(message);
      err.rpcError = msg.error;
      entry.reject(err);
    } else {
      entry.resolve(msg.result);
    }
    return;
  }

  if (typeof msg.method !== 'string') return;

  if (msg.id !== undefined) {
    const rpcId = msg.id;
    const method = msg.method;
    const params = msg.params || {};

    if (method === 'host.open') {
      handleHostOpen(rpcId, params);
      return;
    }

    if (method === 'shell.event') {
      broadcast(uiSubscribers, { kind: 'shell_event', params });
      sendRpcResult(rpcId, { ok: true }).catch(() => {});
      return;
    }

    if (
      method === 'wake.deliver' ||
      method === 'session.models' ||
      method === 'session.start' ||
      method === 'sample.create'
    ) {
      if (bridgeSubscribers.size === 0) {
        if (method === 'wake.deliver') {
          sendRpcResult(rpcId, { status: 'failed' }).catch(() => {});
        } else if (method === 'session.start') {
          sendRpcResult(rpcId, { started: false }).catch(() => {});
        } else if (method === 'session.models') {
          sendRpcResult(rpcId, { models: [] }).catch(() => {});
        } else {
          sendRpcError(rpcId, -32000, 'Open Artifacts bridge host is not connected', {
            code: 'unavailable',
          }).catch(() => {});
        }
        return;
      }
      const key = String(rpcId);
      pendingIncomingRpc.set(key, { rawId: rpcId, method });
      broadcast(bridgeSubscribers, {
        kind: 'rpc_request',
        rpcId: key,
        method,
        params,
      });
      return;
    }

    sendRpcError(rpcId, -32601, 'Method not supported: ' + method).catch(() => {});
    return;
  }

  const method = msg.method;
  const params = msg.params || {};
  if (method === 'bridge.state') {
    bridgeState = params.state === 'connected' ? 'connected' : 'disconnected';
    if (bridgeState === 'connected') {
      lastError = null;
    }
    broadcastStatus();
  } else if (method === 'bridge.reattached') {
    broadcast(bridgeSubscribers, { kind: 'bridge_reattached', params });
  } else if (method === 'sample.cancel') {
    broadcast(bridgeSubscribers, { kind: 'sample_cancel', params });
  } else if (method === 'event') {
    broadcast(uiSubscribers, { kind: 'library_event', event: params });
  }
}

async function pumpProcessOutput(pid, gen) {
  const stdoutParser = createLineParser(
    (line) => {
      try {
        const parsed = JSON.parse(line);
        handleDaemonMessage(parsed);
      } catch (err) {
        console.warn('[open-artifacts] ignoring malformed stdout JSON:', err);
      }
    },
    () => {
      lastError = 'Open Artifacts bridge line exceeded 64 MiB limit';
      if (processId === pid && hostRef) {
        hostRef.invoke({ operation: 'processKill', processId: pid }).catch(() => {});
      }
    },
  );
  const stderrLines = [];

  try {
    while (!closed && processId === pid) {
      const ev = await hostRef.invoke({
        operation: 'processRead',
        processId: pid,
      });
      if (!ev || ev.kind === 'exit') {
        stdoutParser.flush();
        if (processId === pid && !closed) {
          const stderrTail = stderrLines.join('').trim().slice(-400);
          lastError =
            stderrTail ||
            'Open Artifacts bridge exited (code ' + String(ev ? ev.code : null) + ')';
        }
        break;
      }
      if (ev.kind === 'stdout') {
        stdoutParser.push(ev.data, Boolean(ev.binary));
      } else if (ev.kind === 'stderr') {
        const text = ev.binary ? '' : String(ev.data || '');
        if (text) {
          stderrLines.push(text);
          if (stderrLines.length > 20) stderrLines.shift();
        }
      }
    }
  } catch (err) {
    if (!closed && processId === pid) {
      lastError = String(err && err.message ? err.message : err);
    }
  } finally {
    if (processId === pid && connectionGen === gen) {
      processId = null;
      bridgeState = 'disconnected';
      attachedSessions.clear();
      rejectAllPending(lastError || 'Open Artifacts bridge disconnected');
      broadcastStatus();
      if (!closed) {
        scheduleReconnect();
      }
    }
  }
}

function scheduleReconnect() {
  if (closed || reconnectTimer !== null || connectPromise !== null) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureConnected().catch(() => {});
  }, delay);
}

async function performHandshake(pid, gen) {
  const helloRes = await callDaemon('hello', buildHelloParams(config), RPC_TIMEOUT_MS);
  if (closed || processId !== pid || connectionGen !== gen) {
    throw new Error('bridge closed during handshake');
  }
  daemonVersion = helloRes && typeof helloRes.daemon === 'string' ? helloRes.daemon : null;
  daemonFeatures = helloRes && Array.isArray(helloRes.features) ? helloRes.features : [];
  bridgeState = 'connected';
  lastError = null;
  reconnectDelayMs = INITIAL_RECONNECT_MS;

  await callDaemon('subscribe', { on: true }, RPC_TIMEOUT_MS).catch(() => {});
  try {
    const toolsRes = await callDaemon('tools.list', {}, RPC_TIMEOUT_MS);
    const normalized = normalizeToolDefinitions(toolsRes);
    if (normalized.length > 0) {
      cachedTools = normalized;
    }
  } catch (err) {
    console.warn('[open-artifacts] tools.list after hello failed:', err);
  }
  broadcastStatus();
}

function ensureConnected() {
  if (closed) {
    return Promise.reject(new Error('Open Artifacts tools host is closed'));
  }
  if (processId !== null && bridgeState === 'connected') {
    return Promise.resolve();
  }
  if (connectPromise !== null) {
    return connectPromise;
  }

  connectPromise = (async () => {
    const candidates = resolveCliCandidates(config);
    const env =
      config.env && typeof config.env === 'object' && !Array.isArray(config.env)
        ? Object.fromEntries(
            Object.entries(config.env).filter(
              ([k, v]) => typeof k === 'string' && typeof v === 'string',
            ),
          )
        : {};

    let lastSpawnError = null;
    for (const candidate of candidates) {
      if (closed) return;
      try {
        const spawned = await hostRef.invoke({
          operation: 'processSpawn',
          command: candidate.command,
          args: candidate.args,
          env,
        });
        const pid = spawned.processId;
        const gen = ++connectionGen;
        processId = pid;
        activeCommandLabel = candidate.label;
        lastError = null;
        broadcastStatus();

        // Drain stdout/stderr concurrently so handshake responses are received immediately.
        pumpProcessOutput(pid, gen);

        await performHandshake(pid, gen);
        return;
      } catch (err) {
        lastSpawnError = err;
        lastError = String(err && err.message ? err.message : err);
        if (processId !== null) {
          const stalePid = processId;
          processId = null;
          await hostRef.invoke({ operation: 'processKill', processId: stalePid }).catch(() => {});
        }
      }
    }

    bridgeState = 'disconnected';
    broadcastStatus();
    scheduleReconnect();
    throw lastSpawnError || new Error('Unable to start Open Artifacts CLI');
  })().finally(() => {
    connectPromise = null;
  });

  return connectPromise;
}

async function ensureSessionAttached(sessionId, workspacePath) {
  const workspace =
    typeof workspacePath === 'string' && workspacePath.trim().length > 0
      ? workspacePath.trim()
      : null;
  const existing = attachedSessions.get(sessionId);
  if (existing && existing.gen === connectionGen && existing.workspace === workspace) {
    return;
  }
  const params = workspace ? { session: sessionId, workspace } : { session: sessionId };
  await callDaemon('session.attach', params);
  attachedSessions.set(sessionId, { gen: connectionGen, workspace });
}

export async function activate(configuration, host) {
  config = configuration && typeof configuration === 'object' ? configuration : {};
  hostRef = host;
  closed = false;

  // Start connecting in the background so Host activation never stalls on cold npx downloads.
  ensureConnected().catch((err) => {
    console.warn('[open-artifacts] initial bridge connect failed:', err);
  });

  return {
    tools: {
      contract: TOOL_PROVIDER_CONTRACT,
      service: ['toolsService'],
    },
    daemon: {
      contract: DAEMON_CONTRACT,
      service: ['daemonService'],
    },
  };
}

export async function close() {
  closed = true;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  for (const sub of bridgeSubscribers) sub.close();
  bridgeSubscribers.clear();
  for (const sub of uiSubscribers) sub.close();
  uiSubscribers.clear();
  uiViewers.clear();
  rejectAllPending('Open Artifacts tools host closing');
  if (processId !== null && hostRef !== null) {
    const pid = processId;
    processId = null;
    await hostRef.invoke({ operation: 'processKill', processId: pid }).catch(() => {});
  }
}

export const toolsService = {
  async listTools() {
    if (!cachedTools && !closed) {
      await Promise.race([
        ensureConnected().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, LIST_TOOLS_WAIT_MS)),
      ]);
    }
    if (processId !== null && bridgeState === 'connected') {
      try {
        const res = await callDaemon('tools.list', {}, RPC_TIMEOUT_MS);
        const normalized = normalizeToolDefinitions(res);
        if (normalized.length > 0) {
          cachedTools = normalized;
        }
      } catch (err) {
        console.warn('[open-artifacts] live tools.list failed:', err);
      }
    }
    return {
      tools: cachedTools && cachedTools.length > 0 ? cachedTools : FALLBACK_TOOL_DEFINITIONS,
    };
  },

  async callTool(input) {
    const name = input && typeof input.name === 'string' ? input.name : '';
    const args = input && input.arguments !== undefined ? input.arguments : {};
    const sessionId = input && typeof input.sessionId === 'string' ? input.sessionId : '';
    const workspacePath =
      input && typeof input.workspacePath === 'string' ? input.workspacePath : null;

    if (!name || !sessionId) {
      return {
        content: { error: { code: 'invalid_request', message: 'name and sessionId are required' } },
        isError: true,
      };
    }

    try {
      await ensureConnected();
      await ensureSessionAttached(sessionId, workspacePath);
      const rpcParams = {
        name,
        arguments: args,
        session: sessionId,
      };
      if (workspacePath) {
        rpcParams.workspace = workspacePath;
      }
      const res = await callDaemon('tools.call', rpcParams, RPC_TIMEOUT_MS);
      return unwrapToolCallResult(res);
    } catch (err) {
      return {
        content: {
          error: {
            code: 'bridge_error',
            message: String(err && err.message ? err.message : err),
          },
        },
        isError: true,
      };
    }
  },
};

export const daemonService = {
  async status() {
    return getStatusSnapshot();
  },

  async listArtifacts(input) {
    try {
      await ensureConnected();
      const args = { action: 'list', scope: 'all' };
      if (input && typeof input.query === 'string' && input.query.trim()) {
        args.query = input.query.trim();
      }
      const res = await callDaemon('tools.call', { name: 'Artifact', arguments: args });
      return {
        artifacts: normalizeArtifactsList(res),
        status: getStatusSnapshot(),
      };
    } catch (err) {
      return {
        artifacts: [],
        error: String(err && err.message ? err.message : err),
        status: getStatusSnapshot(),
      };
    }
  },

  async openView(input) {
    const rawUrl = input && typeof input.url === 'string' ? input.url : '';
    const url = canonicalArtifactUrl(rawUrl);
    if (!url) {
      throw new Error('openView requires an artifact id or URL');
    }
    await ensureConnected();
    return await callDaemon('view.open', { url });
  },

  async bridgeEvents(_input, _obs, context) {
    const sub = createSubscriber();
    bridgeSubscribers.add(sub);
    sub.push({ kind: 'bridge_state', state: bridgeState, status: getStatusSnapshot() });
    try {
      while (!closed) {
        const next = await sub.next(HEARTBEAT_MS);
        if (next === null) break;
        await context.invoke({ operation: 'emit', value: next });
      }
    } catch {
      // Subscriber disconnected or request revoked.
    } finally {
      bridgeSubscribers.delete(sub);
      sub.close();
    }
    return null;
  },

  async uiEvents(_input, _obs, context) {
    const sub = createSubscriber();
    uiSubscribers.add(sub);
    sub.push({ kind: 'status', status: getStatusSnapshot() });
    try {
      while (!closed) {
        const next = await sub.next(HEARTBEAT_MS);
        if (next === null) break;
        await context.invoke({ operation: 'emit', value: next });
      }
    } catch {
      // Subscriber disconnected or request revoked.
    } finally {
      uiSubscribers.delete(sub);
      sub.close();
    }
    return null;
  },

  async replyRpc(input) {
    const rpcId = input && input.rpcId !== undefined ? String(input.rpcId) : '';
    const entry = pendingIncomingRpc.get(rpcId);
    if (!entry) {
      return { delivered: false };
    }
    pendingIncomingRpc.delete(rpcId);
    if (input.error) {
      await sendRpcError(
        entry.rawId,
        typeof input.error.code === 'number' ? input.error.code : -32000,
        typeof input.error.message === 'string' ? input.error.message : 'bridge error',
        input.error.data,
      );
    } else {
      await sendRpcResult(entry.rawId, input.result);
    }
    return { delivered: true };
  },

  async sendSampleDelta(input) {
    const id = input && typeof input.id === 'string' ? input.id : '';
    const text = input && typeof input.text === 'string' ? input.text : '';
    if (!id || !text) return { sent: false };
    await sendNotification('sample.delta', { id, text });
    return { sent: true };
  },

  async returnInbox(input) {
    if (!input || typeof input !== 'object') return { ok: false };
    await callDaemon('inbox.return', input);
    return { ok: true };
  },

  async reportUiCap(input) {
    const viewerId = input && typeof input.viewerId === 'string' ? input.viewerId : '';
    if (!viewerId) return { ok: false };
    if (input.active === false) {
      uiViewers.delete(viewerId);
    } else {
      uiViewers.set(viewerId, { webview: Boolean(input.webview) });
    }
    broadcastStatus();
    return { ok: true, status: getStatusSnapshot() };
  },

  async replyOpen(input) {
    const requestId = input && typeof input.requestId === 'string' ? input.requestId : '';
    const entry = pendingOpenRequests.get(requestId);
    if (!entry) return { ok: false };
    clearTimeout(entry.timer);
    pendingOpenRequests.delete(requestId);
    entry.resolve(Boolean(input.opened));
    return { ok: true };
  },

  async shellCommand(input) {
    if (!input || typeof input.view !== 'string' || !input.command) {
      return { ok: false };
    }
    await ensureConnected();
    await callDaemon('shell.command', {
      view: input.view,
      command: input.command,
    });
    return { ok: true };
  },
};

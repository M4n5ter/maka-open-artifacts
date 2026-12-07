import { BRIDGE_CONTRACT } from './contracts.mjs';
import {
  buildMakaSampleInput,
  buildWakeDelivery,
  classifySampleError,
  mapMakaModelChoices,
  mapMakaSampleOutput,
  mapSendResultToWakeStatus,
  resolvePickedBackend,
  unwrapOperationReply,
} from './protocol.mjs';

const RETRY_DELAY_MS = 1000;

let hostRef = null;
let config = {};
let closed = false;
let activeSubscriptionId = null;
let daemonState = 'disconnected';
let handledRequests = 0;
let lastError = null;

let modelLookup = new Map();
const activeSamples = new Map();
const cancelledBeforeStart = new Set();

async function mutateImport(importName, method, input) {
  const reply = await hostRef.invoke({
    operation: 'mutate',
    import: importName,
    method,
    input,
    operationId: crypto.randomUUID(),
  });
  return unwrapOperationReply(reply);
}

async function replyRpc(rpcId, payload) {
  await mutateImport('daemon', 'replyRpc', { rpcId, ...payload }).catch((err) => {
    console.warn('[open-artifacts-bridge] replyRpc failed:', err);
  });
}

async function handleWakeDeliver(rpcId, params) {
  const delivery = buildWakeDelivery(params);
  if (!delivery.deliverable) {
    await replyRpc(rpcId, { result: { status: 'failed' } });
    return;
  }
  try {
    const outcome = await mutateImport('agent', 'sessionSend', delivery.input);
    if (!outcome.ok) {
      await replyRpc(rpcId, { result: { status: 'failed' } });
      return;
    }
    await replyRpc(rpcId, {
      result: mapSendResultToWakeStatus(outcome.value, delivery.sessionId),
    });
  } catch (err) {
    lastError = String(err && err.message ? err.message : err);
    await replyRpc(rpcId, { result: { status: 'failed' } });
  }
}

async function handleBridgeReattached(params) {
  const inbox = params && Array.isArray(params.inbox) ? params.inbox : [];
  if (inbox.length === 0) return;

  const session =
    params && params.params && typeof params.params.session === 'string'
      ? params.params.session
      : '';
  const workspace =
    params && params.params && typeof params.params.workspace === 'string'
      ? params.params.workspace
      : null;

  const undelivered = [];
  for (const item of inbox) {
    const text =
      typeof item === 'string'
        ? item
        : item && typeof item.text === 'string'
          ? item.text
          : '';
    const delivery = buildWakeDelivery({ session, text });
    if (!delivery.deliverable) {
      undelivered.push(item);
      continue;
    }
    try {
      const outcome = await mutateImport('agent', 'sessionSend', delivery.input);
      const status = outcome.ok ? mapSendResultToWakeStatus(outcome.value, session).status : 'failed';
      if (status === 'failed') {
        undelivered.push(item);
      }
    } catch {
      undelivered.push(item);
    }
  }

  if (undelivered.length > 0 && session) {
    const returnPayload = { session, messages: undelivered };
    if (workspace) returnPayload.workspace = workspace;
    await mutateImport('daemon', 'returnInbox', returnPayload).catch((err) => {
      console.warn('[open-artifacts-bridge] inbox.return failed:', err);
    });
  }
}

async function fetchAllAgentModels() {
  const choices = [];
  let page = await hostRef.invoke({
    operation: 'call',
    import: 'agent',
    method: 'models',
    input: { kind: 'start', query: '' },
  });
  let pages = 0;
  while (page && page.kind === 'ready') {
    if (Array.isArray(page.choices)) {
      choices.push(...page.choices);
    }
    if (page.complete || !page.next || pages >= 10) break;
    pages += 1;
    page = await hostRef.invoke({
      operation: 'call',
      import: 'agent',
      method: 'models',
      input: {
        kind: 'continue',
        revision: page.revision,
        cursor: page.next,
      },
    });
  }
  return choices;
}

async function handleSessionModels(rpcId) {
  try {
    const choices = await fetchAllAgentModels();
    const mapped = mapMakaModelChoices(choices);
    modelLookup = mapped.lookup;
    await replyRpc(rpcId, { result: mapped.result });
  } catch (err) {
    lastError = String(err && err.message ? err.message : err);
    await replyRpc(rpcId, { result: { models: [] } });
  }
}

async function handleSessionStart(rpcId, params) {
  try {
    const text = params && typeof params.text === 'string' ? params.text : '';
    const artifact =
      params && params.artifact && typeof params.artifact === 'object' ? params.artifact : {};
    const title =
      typeof artifact.title === 'string' && artifact.title.trim().length > 0
        ? artifact.title.trim()
        : 'Artifact Session';

    if (params && params.model && !modelLookup.has(params.model)) {
      const choices = await fetchAllAgentModels().catch(() => []);
      modelLookup = mapMakaModelChoices(choices).lookup;
    }
    const backend = resolvePickedBackend(
      params && params.model,
      params && params.effort,
      modelLookup,
    );

    const workspacePath =
      typeof artifact.root === 'string' && artifact.root.trim().length > 0
        ? artifact.root.trim()
        : typeof config.defaultWorkspace === 'string' && config.defaultWorkspace.trim().length > 0
          ? config.defaultWorkspace.trim()
          : '';

    const createInput = { title };
    if (workspacePath) {
      createInput.workspace = { kind: 'directory', path: workspacePath };
    }
    if (backend) {
      createInput.backend = backend;
    }

    const created = await mutateImport('agent', 'sessionCreate', createInput);
    if (
      !created.ok ||
      !created.value ||
      (created.value.kind !== 'created' && created.value.kind !== 'forked') ||
      !created.value.session ||
      !created.value.session.id
    ) {
      await replyRpc(rpcId, { result: { started: false } });
      return;
    }

    const sessionId = created.value.session.id;
    const resolvedWorkspace =
      created.value.session.workspace &&
      typeof created.value.session.workspace.path === 'string' &&
      created.value.session.workspace.path.length > 0
        ? created.value.session.workspace.path
        : workspacePath || undefined;

    if (text.trim().length > 0) {
      const sendInput = {
        sessionId,
        message: text,
        delivery: 'steer',
        onComplete: 'none',
      };
      if (backend) {
        sendInput.backend = backend;
      }
      const sent = await mutateImport('agent', 'sessionSend', sendInput);
      if (!sent.ok || (sent.value && sent.value.kind === 'rejected')) {
        await replyRpc(rpcId, { result: { started: false } });
        return;
      }
    }

    const result = { started: true, session: sessionId };
    if (resolvedWorkspace) result.workspace = resolvedWorkspace;
    await replyRpc(rpcId, { result });
  } catch (err) {
    lastError = String(err && err.message ? err.message : err);
    await replyRpc(rpcId, { result: { started: false } });
  }
}

async function handleSampleCreate(rpcId, params) {
  const sampleId = params && typeof params.id === 'string' ? params.id : '';
  if (sampleId && cancelledBeforeStart.delete(sampleId)) {
    return;
  }

  let sampleInput;
  try {
    sampleInput = buildMakaSampleInput(params, config);
  } catch (err) {
    await replyRpc(rpcId, {
      error: {
        code: -32602,
        message: String(err && err.message ? err.message : err),
        data: { code: 'invalid_request' },
      },
    });
    return;
  }

  const entry = { mutationId: null, cancelled: false };
  if (sampleId) {
    activeSamples.set(sampleId, entry);
  }

  try {
    const started = await hostRef.invoke({
      operation: 'beginMutation',
      import: 'agent',
      method: 'sample',
      input: sampleInput,
      operationId: crypto.randomUUID(),
    });
    entry.mutationId = started.mutationId;

    if (entry.cancelled) {
      await hostRef
        .invoke({ operation: 'mutationCancel', mutationId: entry.mutationId })
        .catch(() => {});
      return;
    }

    while (!closed) {
      const step = await hostRef.invoke({
        operation: 'mutationNext',
        mutationId: entry.mutationId,
      });
      if (entry.cancelled) {
        return;
      }
      if (!step) {
        break;
      }
      if (step.kind === 'progress') {
        const deltaText =
          step.value && typeof step.value.text === 'string' ? step.value.text : '';
        if (deltaText && sampleId) {
          await mutateImport('daemon', 'sendSampleDelta', {
            id: sampleId,
            text: deltaText,
          }).catch(() => {});
        }
        continue;
      }
      if (step.kind === 'finished') {
        const outcome = unwrapOperationReply(step.reply);
        if (entry.cancelled || outcome.cancelled) {
          return;
        }
        if (outcome.ok) {
          await replyRpc(rpcId, { result: mapMakaSampleOutput(outcome.value) });
        } else {
          await replyRpc(rpcId, {
            error: {
              code: -32000,
              message: outcome.message,
              data: { code: classifySampleError(outcome.message) },
            },
          });
        }
        return;
      }
    }
  } catch (err) {
    if (entry.cancelled) {
      return;
    }
    const message = String(err && err.message ? err.message : err);
    lastError = message;
    await replyRpc(rpcId, {
      error: {
        code: -32000,
        message,
        data: { code: classifySampleError(message) },
      },
    });
  } finally {
    if (sampleId && activeSamples.get(sampleId) === entry) {
      activeSamples.delete(sampleId);
    }
  }
}

function handleSampleCancel(params) {
  const sampleId = params && typeof params.id === 'string' ? params.id : '';
  if (!sampleId) return;
  const entry = activeSamples.get(sampleId);
  if (!entry) {
    cancelledBeforeStart.add(sampleId);
    if (cancelledBeforeStart.size > 64) {
      const oldest = cancelledBeforeStart.values().next().value;
      cancelledBeforeStart.delete(oldest);
    }
    return;
  }
  entry.cancelled = true;
  activeSamples.delete(sampleId);
  if (entry.mutationId !== null && hostRef !== null) {
    hostRef
      .invoke({ operation: 'mutationCancel', mutationId: entry.mutationId })
      .catch(() => {});
  }
}

function dispatchBridgeEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.kind === 'heartbeat') return;
  if (ev.kind === 'bridge_state') {
    daemonState = ev.state === 'connected' ? 'connected' : 'disconnected';
    return;
  }
  if (ev.kind === 'bridge_reattached') {
    handledRequests += 1;
    handleBridgeReattached(ev.params).catch((err) => {
      lastError = String(err && err.message ? err.message : err);
    });
    return;
  }
  if (ev.kind === 'sample_cancel') {
    handleSampleCancel(ev.params);
    return;
  }
  if (ev.kind === 'rpc_request') {
    handledRequests += 1;
    const { rpcId, method, params } = ev;
    if (method === 'wake.deliver') {
      handleWakeDeliver(rpcId, params);
    } else if (method === 'session.models') {
      handleSessionModels(rpcId);
    } else if (method === 'session.start') {
      handleSessionStart(rpcId, params);
    } else if (method === 'sample.create') {
      handleSampleCreate(rpcId, params);
    }
  }
}

async function runBridgeLoop() {
  while (!closed) {
    try {
      const sub = await hostRef.invoke({
        operation: 'subscribe',
        import: 'daemon',
        method: 'bridgeEvents',
        input: {},
      });
      activeSubscriptionId = sub.subscriptionId;
      while (!closed) {
        const step = await hostRef.invoke({
          operation: 'subscriptionNext',
          subscriptionId: activeSubscriptionId,
        });
        if (!step || step.done) break;
        dispatchBridgeEvent(step.value);
      }
    } catch (err) {
      if (!closed) {
        lastError = String(err && err.message ? err.message : err);
      }
    } finally {
      if (activeSubscriptionId !== null && hostRef !== null) {
        const id = activeSubscriptionId;
        activeSubscriptionId = null;
        await hostRef
          .invoke({ operation: 'subscriptionClose', subscriptionId: id })
          .catch(() => {});
      }
    }
    if (!closed) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

export async function activate(configuration, host) {
  config = configuration && typeof configuration === 'object' ? configuration : {};
  hostRef = host;
  closed = false;

  runBridgeLoop();

  return {
    bridge: {
      contract: BRIDGE_CONTRACT,
      service: ['bridgeService'],
    },
  };
}

export async function close() {
  closed = true;
  for (const entry of activeSamples.values()) {
    entry.cancelled = true;
    if (entry.mutationId !== null && hostRef !== null) {
      await hostRef
        .invoke({ operation: 'mutationCancel', mutationId: entry.mutationId })
        .catch(() => {});
    }
  }
  activeSamples.clear();
  if (activeSubscriptionId !== null && hostRef !== null) {
    const id = activeSubscriptionId;
    activeSubscriptionId = null;
    await hostRef
      .invoke({ operation: 'subscriptionClose', subscriptionId: id })
      .catch(() => {});
  }
}

export const bridgeService = {
  async status() {
    return {
      daemonState,
      activeSamples: activeSamples.size,
      handledRequests,
      lastError,
    };
  },
};

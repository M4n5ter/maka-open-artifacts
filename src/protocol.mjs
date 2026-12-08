export const PROTOCOL_VERSION = 1;
export const HARNESS_NAME = 'maka';
export const MAX_JSONRPC_LINE_BYTES = 64 * 1024 * 1024;

export const TOOL_PRESENTATIONS = Object.freeze({
  Artifact: 'openartifacts.open-artifacts@1/Artifact',
  ArtifactData: 'openartifacts.open-artifacts@1/ArtifactData',
  ArtifactComments: 'openartifacts.open-artifacts@1/ArtifactComments',
});

export function toolPresentationForName(name) {
  return typeof name === 'string' && Object.hasOwn(TOOL_PRESENTATIONS, name)
    ? TOOL_PRESENTATIONS[name]
    : undefined;
}

export const FALLBACK_TOOL_DEFINITIONS = [
  {
    name: 'Artifact',
    description:
      'Create, list, inspect, open, update, or run actions on Open Artifacts interactive artifacts.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
      },
      additionalProperties: true,
    },
    nestable: true,
    parallel: false,
    presentation: TOOL_PRESENTATIONS.Artifact,
  },
  {
    name: 'ArtifactData',
    description: 'Read or write structured data stored inside an Open Artifacts artifact.',
    inputSchema: {
      type: 'object',
      additionalProperties: true,
    },
    nestable: true,
    parallel: false,
    presentation: TOOL_PRESENTATIONS.ArtifactData,
  },
  {
    name: 'ArtifactComments',
    description: 'List, read, reply to, or resolve comment threads on an Open Artifacts artifact.',
    inputSchema: {
      type: 'object',
      additionalProperties: true,
    },
    nestable: true,
    parallel: false,
    presentation: TOOL_PRESENTATIONS.ArtifactComments,
  },
];

export function resolveCliCandidates(config = {}) {
  const extraArgs = Array.isArray(config.extraArgs)
    ? config.extraArgs.filter((v) => typeof v === 'string' && v.length > 0)
    : [];
  const harnessArgs = ['harness', '--stdio', '--harness', HARNESS_NAME, ...extraArgs];
  const cliPath = typeof config.cliPath === 'string' ? config.cliPath.trim() : '';

  if (cliPath.length > 0) {
    if (/\.(mjs|cjs|js)$/i.test(cliPath)) {
      return [
        {
          command: 'node',
          args: [cliPath, ...harnessArgs],
          label: 'node ' + cliPath,
        },
      ];
    }
    return [
      {
        command: cliPath,
        args: harnessArgs,
        label: cliPath,
      },
    ];
  }

  const candidates = [
    {
      command: 'open-artifacts',
      args: harnessArgs,
      label: 'open-artifacts',
    },
  ];

  if (config.useNpxFallback !== false) {
    const pkg =
      typeof config.cliPackage === 'string' && config.cliPackage.trim().length > 0
        ? config.cliPackage.trim()
        : '@openartifactsai/cli';
    candidates.push({
      command: 'npx',
      args: ['-y', pkg, ...harnessArgs],
      label: 'npx -y ' + pkg,
    });
  }

  return candidates;
}

export function decodeBase64Bytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createLineParser(onLine, onOverflow) {
  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();
  let pending = '';
  let hasBufferedUtf8 = false;

  return {
    push(data, binary = false) {
      let text;
      if (binary) {
        const bytes = typeof data === 'string' ? decodeBase64Bytes(data) : data;
        text = decoder.decode(bytes, { stream: true });
        hasBufferedUtf8 = true;
      } else if (hasBufferedUtf8) {
        text = decoder.decode(encoder.encode(data), { stream: true });
        hasBufferedUtf8 = false;
      } else {
        text = data;
      }

      if (!text) return;
      pending += text;

      let newlineIdx = pending.indexOf('\n');
      while (newlineIdx !== -1) {
        let line = pending.slice(0, newlineIdx);
        pending = pending.slice(newlineIdx + 1);
        if (line.endsWith('\r')) {
          line = line.slice(0, -1);
        }
        if (line.length > 0) {
          onLine(line);
        }
        newlineIdx = pending.indexOf('\n');
      }

      if (pending.length > MAX_JSONRPC_LINE_BYTES) {
        pending = '';
        if (onOverflow) onOverflow();
      }
    },
    flush() {
      const tail = hasBufferedUtf8 ? decoder.decode() : '';
      hasBufferedUtf8 = false;
      const line = (pending + tail).replace(/\r$/, '');
      pending = '';
      if (line.length > 0) {
        onLine(line);
      }
    },
  };
}

export function buildHelloParams(config = {}) {
  const agentName =
    typeof config.agentName === 'string' && config.agentName.trim().length > 0
      ? config.agentName.trim()
      : 'Maka';

  const caps = {
    agentName,
    tools: 'native',
    library: 'own',
    wake: { resume: true },
    open: {
      embed: 'view',
      origins: [],
      remote: 'deny',
    },
  };

  if (config.enableSampling !== false) {
    caps.sample = {
      tiers: ['quick', 'default', 'complex'],
      stream: true,
      inherit: true,
    };
  }

  if (config.enableSessions !== false) {
    caps.sessions = {
      start: true,
      models: true,
    };
  }

  return {
    harness: HARNESS_NAME,
    protocols: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    caps,
    profile: {
      title: agentName,
      agentName,
      open: config.openPolicy === 'browser' ? 'browser' : 'host',
    },
  };
}

export function normalizeToolDefinitions(rawList) {
  const items = Array.isArray(rawList)
    ? rawList
    : rawList && Array.isArray(rawList.tools)
      ? rawList.tools
      : [];
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) continue;
    const description =
      typeof item.description === 'string' && item.description.trim().length > 0
        ? item.description.trim()
        : name;
    const inputSchema =
      item.inputSchema !== undefined
        ? item.inputSchema
        : item.input_schema !== undefined
          ? item.input_schema
          : { type: 'object', additionalProperties: true };
    const presentation =
      typeof item.presentation === 'string' && item.presentation.trim().length > 0
        ? item.presentation.trim()
        : toolPresentationForName(name);
    out.push({
      name,
      description,
      inputSchema,
      nestable: item.nestable !== false,
      parallel: item.parallel === true,
      ...(presentation ? { presentation } : {}),
    });
  }
  return out;
}

const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const VALID_IMAGE_DETAILS = new Set(['auto', 'low', 'high', 'original']);
const DATA_URL_BASE64_RE = /^data:([^;,]+);base64,(.+)$/is;

function normalizeToolImage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawData = typeof raw.data === 'string' ? raw.data.trim() : '';
  let mimeType =
    typeof raw.mimeType === 'string'
      ? raw.mimeType.trim()
      : typeof raw.mediaType === 'string'
        ? raw.mediaType.trim()
        : '';
  let data = rawData;
  const dataUrlMatch = DATA_URL_BASE64_RE.exec(rawData);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].trim();
    data = dataUrlMatch[2].trim();
  }
  mimeType = mimeType.toLowerCase();
  if (!data || !SUPPORTED_IMAGE_MIMES.has(mimeType)) return null;
  const detail =
    typeof raw.detail === 'string' && VALID_IMAGE_DETAILS.has(raw.detail) ? raw.detail : undefined;
  return detail ? { data, mimeType, detail } : { data, mimeType };
}

export function unwrapToolCallResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { content: result ?? null, isError: false };
  }
  const isError =
    result.isError === true ||
    result.is_error === true ||
    (result.error !== undefined && result.error !== null);

  const images = [];
  let strippedTopImages = false;
  if (Array.isArray(result.images)) {
    for (const entry of result.images) {
      const normalized = normalizeToolImage(entry);
      if (normalized) {
        images.push(normalized);
        strippedTopImages = true;
      }
    }
  }

  let strippedContentBlocks = false;
  let remainingBlocks = null;
  if (Array.isArray(result.content)) {
    remainingBlocks = [];
    for (const block of result.content) {
      if (block && typeof block === 'object' && block.type === 'image') {
        const normalized = normalizeToolImage(block);
        if (normalized) {
          images.push(normalized);
          strippedContentBlocks = true;
          continue;
        }
      }
      remainingBlocks.push(block);
    }
  }

  if (images.length === 0) {
    return { content: result, isError };
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(result)) {
    if (key === 'images' && strippedTopImages) continue;
    if (key === 'content' && strippedContentBlocks) {
      sanitized.content = remainingBlocks;
      continue;
    }
    sanitized[key] = value;
  }
  return { content: sanitized, isError, images };
}

export function extractArtifactId(uriOrId) {
  if (typeof uriOrId !== 'string') return null;
  const trimmed = uriOrId.trim();
  if (!trimmed) return null;
  const schemeMatch = /^open-artifacts?:\/\/(?:artifact\/)?([^/?#]+)/i.exec(trimmed);
  if (schemeMatch && schemeMatch[1]) {
    try {
      return decodeURIComponent(schemeMatch[1]);
    } catch {
      return schemeMatch[1];
    }
  }
  const pathMatch = /\/a\/([^/?#]+)/.exec(trimmed);
  if (pathMatch && pathMatch[1]) {
    try {
      return decodeURIComponent(pathMatch[1]);
    } catch {
      return pathMatch[1];
    }
  }
  if (!trimmed.includes('://') && !trimmed.includes('/')) {
    return trimmed;
  }
  return null;
}

export function canonicalArtifactUrl(uriOrId) {
  const id = extractArtifactId(uriOrId);
  if (id) return 'open-artifacts://artifact/' + encodeURIComponent(id);
  return typeof uriOrId === 'string' ? uriOrId.trim() : '';
}

export function normalizeArtifactsList(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw && Array.isArray(raw.artifacts)
      ? raw.artifacts
      : raw && Array.isArray(raw.items)
        ? raw.items
        : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id =
      typeof item.id === 'string'
        ? item.id
        : extractArtifactId(item.url || item.view_url || item.viewUrl || '');
    if (!id) continue;
    const url =
      typeof item.url === 'string' && item.url.trim().length > 0
        ? item.url.trim()
        : canonicalArtifactUrl(id);
    const viewUrl =
      typeof item.view_url === 'string'
        ? item.view_url
        : typeof item.viewUrl === 'string'
          ? item.viewUrl
          : '';
    out.push({
      id,
      url,
      title:
        typeof item.title === 'string' && item.title.trim().length > 0 ? item.title.trim() : id,
      type: typeof item.type === 'string' ? item.type : '',
      root: typeof item.root === 'string' ? item.root : '',
      viewUrl,
      updatedAt:
        typeof item.updatedAt === 'string'
          ? item.updatedAt
          : typeof item.updated_at === 'string'
            ? item.updated_at
            : typeof item.createdAt === 'string'
              ? item.createdAt
              : '',
      remote: Boolean(item.remote),
    });
  }
  return out;
}

export function unwrapOperationReply(reply) {
  if (!reply || typeof reply !== 'object') {
    return { ok: false, message: 'empty operation reply' };
  }
  const receipt = reply.receipt;
  if (!receipt || typeof receipt !== 'object') {
    return { ok: false, message: 'missing operation receipt' };
  }
  if (receipt.kind === 'recorded') {
    const outcome = receipt.outcome;
    if (!outcome || typeof outcome !== 'object') {
      return { ok: false, message: 'missing recorded outcome' };
    }
    if (outcome.kind === 'returned') {
      const result = outcome.result;
      if (result && result.kind === 'success') {
        return { ok: true, value: result.value };
      }
      if (result && result.kind === 'failure') {
        return {
          ok: false,
          message:
            typeof result.diagnostic === 'string' && result.diagnostic.length > 0
              ? result.diagnostic
              : 'operation failed',
        };
      }
    }
    if (outcome.kind === 'not_executed') {
      return { ok: false, cancelled: true, message: 'operation was not executed' };
    }
    if (outcome.kind === 'unknown') {
      return {
        ok: false,
        message:
          typeof outcome.diagnostic === 'string' && outcome.diagnostic.length > 0
            ? outcome.diagnostic
            : 'operation outcome unknown',
      };
    }
    return { ok: false, message: 'operation outcome: ' + String(outcome.kind) };
  }
  if (receipt.kind === 'unavailable') {
    return {
      ok: false,
      message:
        typeof receipt.diagnostic === 'string' && receipt.diagnostic.length > 0
          ? receipt.diagnostic
          : 'operation receipt unavailable',
    };
  }
  return {
    ok: false,
    message: 'operation receipt: ' + String(receipt.kind),
  };
}

export function buildWakeDelivery(params) {
  if (!params || typeof params !== 'object') {
    return { deliverable: false, reason: 'invalid wake payload' };
  }
  const sessionId = typeof params.session === 'string' ? params.session.trim() : '';
  const text = typeof params.text === 'string' ? params.text : '';
  if (!sessionId) {
    return { deliverable: false, reason: 'missing session id' };
  }
  if (!text.trim()) {
    return { deliverable: false, reason: 'empty wake text' };
  }
  return {
    deliverable: true,
    sessionId,
    input: {
      sessionId,
      message: text,
      delivery: 'steer',
      onComplete: 'none',
    },
  };
}

export function mapSendResultToWakeStatus(sendResult, fallbackSessionId) {
  if (!sendResult || typeof sendResult !== 'object') {
    return { status: 'failed' };
  }
  const session =
    typeof sendResult.sessionId === 'string' && sendResult.sessionId.length > 0
      ? sendResult.sessionId
      : fallbackSessionId;
  switch (sendResult.kind) {
    case 'started':
      return { status: 'resumed', session };
    case 'queued':
    case 'posted':
      return { status: 'delivered', session };
    default:
      return { status: 'failed' };
  }
}

const EFFORT_LABELS = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};

export function encodeBackendChoiceId(choice, index) {
  const sel = choice && choice.selection;
  if (sel && sel.kind === 'model') {
    const base =
      'model:' +
      sel.connectionId +
      ':' +
      sel.modelId +
      (sel.serviceTier ? ':' + sel.serviceTier : '');
    if (base.length <= 200) return base;
  } else if (sel && sel.kind === 'executor') {
    const base = 'executor:' + JSON.stringify(sel.selection);
    if (base.length <= 200) return base;
  }
  return 'choice:' + index;
}

export function mapMakaModelChoices(choices) {
  const models = [];
  const lookup = new Map();
  let defaultChoice = undefined;

  if (!Array.isArray(choices)) {
    return { result: { models }, lookup };
  }

  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i];
    if (!choice || typeof choice !== 'object' || !choice.selection) continue;
    const id = encodeBackendChoiceId(choice, i);
    const label =
      typeof choice.label === 'string' && choice.label.trim().length > 0 ? choice.label.trim() : id;
    const group =
      typeof choice.sourceName === 'string' && choice.sourceName.trim().length > 0
        ? choice.sourceName.trim()
        : undefined;
    const levels = Array.isArray(choice.thinkingLevels)
      ? choice.thinkingLevels.filter((lvl) => typeof lvl === 'string' && lvl.length > 0)
      : [];
    const efforts =
      levels.length > 0
        ? levels.map((lvl) => ({
            id: lvl,
            label: EFFORT_LABELS[lvl] || lvl,
          }))
        : undefined;
    const defaultEffort =
      typeof choice.defaultThinkingLevel === 'string' && levels.includes(choice.defaultThinkingLevel)
        ? choice.defaultThinkingLevel
        : efforts && efforts.length > 0
          ? efforts[0].id
          : undefined;

    const mapped = { id, label };
    if (group) mapped.group = group;
    if (efforts) mapped.efforts = efforts;
    if (defaultEffort) mapped.defaultEffort = defaultEffort;

    models.push(mapped);
    lookup.set(id, choice.selection);

    if (!defaultChoice) {
      defaultChoice = defaultEffort ? { model: id, effort: defaultEffort } : { model: id };
    }
  }

  const result = defaultChoice ? { models, default: defaultChoice } : { models };
  return { result, lookup };
}

export function resolvePickedBackend(modelId, effort, lookup) {
  if (!modelId || !lookup || !lookup.has(modelId)) {
    return undefined;
  }
  const base = lookup.get(modelId);
  if (!base || typeof base !== 'object') return undefined;
  if (base.kind === 'model') {
    const copy = { ...base };
    if (typeof effort === 'string' && effort.length > 0) {
      copy.thinkingLevel = effort;
    }
    return copy;
  }
  return { ...base };
}

const VALID_SAMPLE_THINKING = new Set([
  'least',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

export function mapSampleTurnsToMessages(turns) {
  const messages = [];
  if (!Array.isArray(turns)) return messages;

  for (const turn of turns) {
    if (!turn || typeof turn !== 'object') continue;
    if (turn.role === 'user') {
      const content = typeof turn.content === 'string' ? turn.content : '';
      messages.push({ role: 'user', content: content || ' ' });
    } else if (turn.role === 'assistant') {
      let content = typeof turn.content === 'string' ? turn.content : '';
      if (!content && Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
        content = JSON.stringify({ toolCalls: turn.toolCalls });
      }
      messages.push({ role: 'assistant', content: content || ' ' });
    } else if (turn.role === 'tool' && Array.isArray(turn.results)) {
      messages.push({
        role: 'user',
        content: 'Tool results: ' + JSON.stringify(turn.results),
      });
    }
  }
  return messages;
}

export function buildMakaSampleInput(params, config = {}) {
  if (!params || typeof params !== 'object') {
    throw new Error('invalid sample.create params');
  }
  const messages = mapSampleTurnsToMessages(params.turns);
  if (messages.length === 0) {
    throw new Error('sample.create requires at least one turn');
  }

  const input = { messages };

  if (typeof params.system === 'string' && params.system.length > 0) {
    input.system = params.system;
  }

  if (params.tier === 'inherit' && typeof params.session === 'string' && params.session.trim()) {
    input.sessionId = params.session.trim();
  }

  let thinkingLevel;
  if (typeof params.effort === 'string' && VALID_SAMPLE_THINKING.has(params.effort)) {
    thinkingLevel = params.effort;
  } else if (params.tier === 'quick') {
    thinkingLevel = config.quickThinkingLevel || 'least';
  } else if (params.tier === 'complex') {
    thinkingLevel = config.complexThinkingLevel || 'high';
  } else if (params.tier === 'default') {
    thinkingLevel = config.defaultThinkingLevel || 'low';
  }
  if (thinkingLevel && VALID_SAMPLE_THINKING.has(thinkingLevel)) {
    input.thinkingLevel = thinkingLevel;
  }

  if (Number.isInteger(params.maxOutputTokens) && params.maxOutputTokens >= 1) {
    input.maxTokens = params.maxOutputTokens;
  }

  return input;
}

export function mapMakaSampleOutput(output) {
  if (!output || typeof output !== 'object') {
    return { text: '', stop: 'end' };
  }
  let stop = 'end';
  if (output.finishReason === 'length') stop = 'length';
  else if (output.finishReason === 'tool-calls') stop = 'tools';
  else if (output.finishReason === 'refusal') stop = 'refusal';

  const result = {
    text: typeof output.text === 'string' ? output.text : '',
    stop,
  };
  if (typeof output.modelId === 'string' && output.modelId.length > 0) {
    result.model = output.modelId;
  }
  if (output.usage && typeof output.usage === 'object') {
    const input = Number.isFinite(output.usage.input_tokens) ? output.usage.input_tokens : 0;
    const outputTokens = Number.isFinite(output.usage.output_tokens)
      ? output.usage.output_tokens
      : 0;
    if (input > 0 || outputTokens > 0) {
      result.usage = { input, output: outputTokens };
    }
  }
  return result;
}

export function classifySampleError(message) {
  const lower = String(message || '').toLowerCase();
  if (lower.includes('rate limit') || lower.includes('429') || lower.includes('too many requests')) {
    return 'rate_limited';
  }
  if (
    lower.includes('context length') ||
    lower.includes('prompt too') ||
    lower.includes('too large') ||
    lower.includes('maximum context')
  ) {
    return 'prompt_too_large';
  }
  if (
    lower.includes('session') &&
    (lower.includes('not found') || lower.includes('expired') || lower.includes('unknown'))
  ) {
    return 'session_expired';
  }
  if (
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('not granted') ||
    lower.includes('permission')
  ) {
    return 'not_granted';
  }
  if (
    lower.includes('no model') ||
    lower.includes('unavailable') ||
    lower.includes('not configured') ||
    lower.includes('backend')
  ) {
    return 'unavailable';
  }
  return 'error';
}

export const PACKAGE_ID = 'community.open-artifacts';

export const AGENT_BRIDGE_METHODS = Object.freeze([
  'models',
  'sample',
  'sessionCreate',
  'sessionSend',
]);

export const DAEMON_BRIDGE_METHODS = Object.freeze([
  'bridgeEvents',
  'replyRpc',
  'sendSampleDelta',
  'returnInbox',
]);

export const DAEMON_UI_METHODS = Object.freeze([
  'listArtifacts',
  'openView',
  'uiEvents',
  'reportUiCap',
  'replyOpen',
  'shellCommand',
]);

export const TOOLS_CONFIGURATION_SCHEMA = {
  type: 'object',
  properties: {
    cliPath: {
      type: 'string',
      title: 'CLI Path',
      description:
        'Optional override path to the open-artifacts executable or JS entrypoint (.mjs/.js/.cjs). Leave empty to use open-artifacts on PATH or fall back to npx.',
      default: '',
    },
    useNpxFallback: {
      type: 'boolean',
      title: 'Use npx fallback',
      description:
        'When CLI Path is empty and open-artifacts is not in PATH, launch via npx -y @openartifactsai/cli.',
      default: true,
    },
    cliPackage: {
      type: 'string',
      title: 'npx Package',
      description: 'npm package passed to npx -y when falling back to npx.',
      default: '@openartifactsai/cli',
    },
    agentName: {
      type: 'string',
      title: 'Agent Name',
      description: 'Display name reported to Open Artifacts.',
      default: 'Maka',
    },
    enableSampling: {
      type: 'boolean',
      title: 'Enable Artifact Sampling',
      description: 'Allow Open Artifacts pages to invoke Maka models via agent.sample.',
      default: true,
    },
    enableSessions: {
      type: 'boolean',
      title: 'Enable Session Launch',
      description: 'Allow Open Artifacts to list Maka models and start new Maka sessions.',
      default: true,
    },
    openPolicy: {
      type: 'string',
      enum: ['auto', 'browser'],
      title: 'Open Policy',
      description:
        'auto embeds artifacts in Maka Stage when native WebView is available and falls back to the system browser otherwise; browser always uses the system browser.',
      default: 'auto',
    },
    extraArgs: {
      type: 'array',
      title: 'Extra CLI Arguments',
      items: { type: 'string' },
      default: [],
    },
    env: {
      type: 'object',
      title: 'Environment Overrides',
      additionalProperties: { type: 'string' },
      default: {},
    },
  },
  additionalProperties: false,
};

export const BRIDGE_CONFIGURATION_SCHEMA = {
  type: 'object',
  properties: {
    defaultWorkspace: {
      type: 'string',
      title: 'Default Workspace',
      description:
        'Optional fallback directory when Open Artifacts starts a session for an artifact without a workspace root.',
      default: '',
    },
    quickThinkingLevel: {
      type: 'string',
      enum: ['least', 'off', 'minimal', 'low', 'medium', 'high'],
      title: 'Quick Tier Thinking',
      default: 'least',
    },
    defaultThinkingLevel: {
      type: 'string',
      enum: ['least', 'off', 'minimal', 'low', 'medium', 'high'],
      title: 'Default Tier Thinking',
      default: 'low',
    },
    complexThinkingLevel: {
      type: 'string',
      enum: ['least', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      title: 'Complex Tier Thinking',
      default: 'high',
    },
  },
  additionalProperties: false,
};

export const UI_CONFIGURATION_SCHEMA = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};

const ANY_OBJECT = { type: 'object' };
const ANY_VALUE = {};

function serviceMethod(mode, input = ANY_OBJECT, output = ANY_VALUE) {
  return {
    mode,
    input,
    output,
    resources: {},
  };
}

export function pickServiceContract(contract, methods) {
  if (!contract || !contract.interface || contract.interface.kind !== 'service') {
    throw new Error(`Contract "${contract && contract.name}" is not a service contract.`);
  }
  if (!Array.isArray(methods) || methods.length === 0) {
    throw new Error(`pickServiceContract("${contract.name}") requires at least one method.`);
  }
  const seen = new Set();
  const entries = [];
  for (const name of methods) {
    if (seen.has(name)) {
      throw new Error(`pickServiceContract("${contract.name}") received duplicate method "${name}".`);
    }
    if (!Object.hasOwn(contract.interface.methods, name) || !contract.interface.methods[name]) {
      throw new Error(`Contract "${contract.name}" does not declare method "${name}".`);
    }
    seen.add(name);
    entries.push([name, contract.interface.methods[name]]);
  }
  return {
    ...contract,
    interface: {
      kind: 'service',
      methods: Object.fromEntries(entries),
    },
  };
}

export const DAEMON_CONTRACT = {
  name: 'openartifacts.Daemon',
  version: 1,
  transport: 'remote',
  interface: {
    kind: 'service',
    methods: {
      status: serviceMethod('query', ANY_OBJECT, ANY_OBJECT),
      listArtifacts: serviceMethod('query', ANY_OBJECT, ANY_OBJECT),
      openView: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      bridgeEvents: serviceMethod('subscription', ANY_OBJECT, ANY_OBJECT),
      uiEvents: serviceMethod('subscription', ANY_OBJECT, ANY_OBJECT),
      replyRpc: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      sendSampleDelta: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      returnInbox: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      reportUiCap: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      replyOpen: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
      shellCommand: serviceMethod('mutation', ANY_OBJECT, ANY_OBJECT),
    },
  },
};

export const DAEMON_BRIDGE_CONTRACT = pickServiceContract(DAEMON_CONTRACT, DAEMON_BRIDGE_METHODS);
export const DAEMON_UI_CONTRACT = pickServiceContract(DAEMON_CONTRACT, DAEMON_UI_METHODS);

export const BRIDGE_CONTRACT = {
  name: 'openartifacts.Bridge',
  version: 1,
  transport: 'remote',
  interface: {
    kind: 'service',
    methods: {
      status: serviceMethod('query', ANY_OBJECT, ANY_OBJECT),
    },
  },
};

// Replaced at build time with the exact contract from maka application schema.
export const TOOL_PROVIDER_CONTRACT = null;

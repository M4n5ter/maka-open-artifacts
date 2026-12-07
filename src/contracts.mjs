export const PACKAGE_ID = 'community.open-artifacts';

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
      enum: ['least', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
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

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHelloParams,
  buildMakaSampleInput,
  buildWakeDelivery,
  canonicalArtifactUrl,
  classifySampleError,
  createLineParser,
  extractArtifactId,
  mapMakaModelChoices,
  mapMakaSampleOutput,
  mapSendResultToWakeStatus,
  normalizeArtifactsList,
  FALLBACK_TOOL_DEFINITIONS,
  TOOL_PRESENTATIONS,
  normalizeToolDefinitions,
  resolveCliCandidates,
  resolvePickedBackend,
  unwrapOperationReply,
  unwrapToolCallResult,
} from '../src/protocol.mjs';

test('resolveCliCandidates respects cliPath overrides and npx fallback', () => {
  assert.deepEqual(resolveCliCandidates({ cliPath: '/usr/local/bin/oa-custom' }), [
    {
      command: '/usr/local/bin/oa-custom',
      args: ['harness', '--stdio', '--harness', 'maka'],
      label: '/usr/local/bin/oa-custom',
    },
  ]);

  assert.deepEqual(
    resolveCliCandidates({ cliPath: '/tmp/mock-cli.mjs', extraArgs: ['--verbose'] }),
    [
      {
        command: 'node',
        args: ['/tmp/mock-cli.mjs', 'harness', '--stdio', '--harness', 'maka', '--verbose'],
        label: 'node /tmp/mock-cli.mjs',
      },
    ],
  );

  assert.deepEqual(resolveCliCandidates({}), [
    {
      command: 'open-artifacts',
      args: ['harness', '--stdio', '--harness', 'maka'],
      label: 'open-artifacts',
    },
    {
      command: 'npx',
      args: ['-y', '@openartifactsai/cli', 'harness', '--stdio', '--harness', 'maka'],
      label: 'npx -y @openartifactsai/cli',
    },
  ]);

  assert.deepEqual(resolveCliCandidates({ useNpxFallback: false }), [
    {
      command: 'open-artifacts',
      args: ['harness', '--stdio', '--harness', 'maka'],
      label: 'open-artifacts',
    },
  ]);
});

test('createLineParser reassembles split multi-byte UTF-8 binary chunks cleanly', () => {
  const lines = [];
  const parser = createLineParser((line) => lines.push(line));
  const payload = JSON.stringify({ title: '你好世界 🚀 交互文档' }) + '\r\n' + JSON.stringify({ ok: true }) + '\n';
  const full = Buffer.from(payload, 'utf8');
  // Split directly inside a 3-byte UTF-8 character to force Host binary base64 framing.
  const cut = full.indexOf(0xe4) + 1;
  const part1 = full.subarray(0, cut).toString('base64');
  const part2 = full.subarray(cut).toString('base64');

  parser.push(part1, true);
  assert.equal(lines.length, 0);
  parser.push(part2, true);
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), { title: '你好世界 🚀 交互文档' });
  assert.deepEqual(JSON.parse(lines[1]), { ok: true });
});

test('buildHelloParams declares stdio capabilities without token', () => {
  const hello = buildHelloParams({ agentName: 'Maka', openPolicy: 'auto' });
  assert.equal(hello.harness, 'maka');
  assert.equal('token' in hello, false);
  assert.deepEqual(hello.protocols, { min: 1, max: 1 });
  assert.equal(hello.caps.tools, 'native');
  assert.equal(hello.caps.library, 'own');
  assert.deepEqual(hello.caps.wake, { resume: true });
  assert.deepEqual(hello.caps.open, { embed: 'view', origins: [], remote: 'deny' });
  assert.deepEqual(hello.caps.sample, {
    tiers: ['quick', 'default', 'complex'],
    stream: true,
    inherit: true,
  });
  assert.deepEqual(hello.caps.sessions, { start: true, models: true });
  assert.equal(hello.profile.open, 'host');

  const restricted = buildHelloParams({
    enableSampling: false,
    enableSessions: false,
    openPolicy: 'browser',
  });
  assert.equal(restricted.caps.sample, undefined);
  assert.equal(restricted.caps.sessions, undefined);
  assert.equal(restricted.profile.open, 'browser');
});

test('artifact URI parsing and list normalization handle scheme, HTTP path, and bare id', () => {
  assert.equal(extractArtifactId('open-artifacts://artifact/art-42'), 'art-42');
  assert.equal(extractArtifactId('open-artifact://art-42'), 'art-42');
  assert.equal(extractArtifactId('http://127.0.0.1:4800/a/art-42#sec'), 'art-42');
  assert.equal(extractArtifactId('art-42'), 'art-42');
  assert.equal(canonicalArtifactUrl('art 42'), 'open-artifacts://artifact/art%2042');

  const items = normalizeArtifactsList({
    artifacts: [
      { id: 'a1', title: 'Board', type: 'canvas', view_url: 'http://127.0.0.1:4800/a/a1' },
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'open-artifacts://artifact/a1');
  assert.equal(items[0].viewUrl, 'http://127.0.0.1:4800/a/a1');
});

test('tool normalization and call result error unwrapping', () => {
  assert.equal(FALLBACK_TOOL_DEFINITIONS[0].presentation, TOOL_PRESENTATIONS.Artifact);
  assert.equal(FALLBACK_TOOL_DEFINITIONS[1].presentation, TOOL_PRESENTATIONS.ArtifactData);
  assert.equal(FALLBACK_TOOL_DEFINITIONS[2].presentation, TOOL_PRESENTATIONS.ArtifactComments);

  const tools = normalizeToolDefinitions({
    tools: [
      { name: 'Artifact', description: 'Manage artifacts', input_schema: { type: 'object' } },
      {
        name: 'CustomTool',
        description: 'Custom',
        inputSchema: { type: 'object' },
        presentation: 'openartifacts.open-artifacts@1/CustomTool',
      },
      { name: 'PlainTool', description: 'Plain', inputSchema: { type: 'object' } },
    ],
  });
  assert.deepEqual(tools, [
    {
      name: 'Artifact',
      description: 'Manage artifacts',
      inputSchema: { type: 'object' },
      nestable: true,
      parallel: false,
      presentation: TOOL_PRESENTATIONS.Artifact,
    },
    {
      name: 'CustomTool',
      description: 'Custom',
      inputSchema: { type: 'object' },
      nestable: true,
      parallel: false,
      presentation: 'openartifacts.open-artifacts@1/CustomTool',
    },
    {
      name: 'PlainTool',
      description: 'Plain',
      inputSchema: { type: 'object' },
      nestable: true,
      parallel: false,
    },
  ]);

  assert.deepEqual(unwrapToolCallResult({ id: 'a1' }), { content: { id: 'a1' }, isError: false });
  assert.deepEqual(unwrapToolCallResult({ error: { code: 'not_found', message: 'missing' } }), {
    content: { error: { code: 'not_found', message: 'missing' } },
    isError: true,
  });
});

test('unwrapOperationReply handles recorded success, failure, not_executed, and unavailable', () => {
  assert.deepEqual(
    unwrapOperationReply({
      receipt: {
        kind: 'recorded',
        outcome: { kind: 'returned', result: { kind: 'success', value: { ok: 1 } } },
      },
    }),
    { ok: true, value: { ok: 1 } },
  );

  assert.deepEqual(
    unwrapOperationReply({
      receipt: {
        kind: 'recorded',
        outcome: { kind: 'returned', result: { kind: 'failure', diagnostic: 'rate limit hit' } },
      },
    }),
    { ok: false, message: 'rate limit hit' },
  );

  assert.equal(
    unwrapOperationReply({
      receipt: {
        kind: 'recorded',
        outcome: { kind: 'not_executed', proof: { kind: 'provider_prevented_before_start' } },
      },
    }).cancelled,
    true,
  );
});

test('wake delivery and SendResult mapping', () => {
  assert.equal(buildWakeDelivery({ session: '', text: 'hi' }).deliverable, false);
  const deliv = buildWakeDelivery({ session: 's1', text: '[Artifact comment sent to agent]\nfix' });
  assert.equal(deliv.deliverable, true);
  assert.deepEqual(deliv.input, {
    sessionId: 's1',
    message: '[Artifact comment sent to agent]\nfix',
    delivery: 'steer',
    onComplete: 'none',
  });

  assert.deepEqual(mapSendResultToWakeStatus({ kind: 'started', sessionId: 's1' }, 's1'), {
    status: 'resumed',
    session: 's1',
  });
  assert.deepEqual(mapSendResultToWakeStatus({ kind: 'queued', sessionId: 's1' }, 's1'), {
    status: 'delivered',
    session: 's1',
  });
  assert.deepEqual(mapSendResultToWakeStatus({ kind: 'rejected', sessionId: 's1' }, 's1'), {
    status: 'failed',
  });
});

test('model choices roundtrip preserves BackendPreference and effort selection', () => {
  const { result, lookup } = mapMakaModelChoices([
    {
      selection: {
        kind: 'model',
        connectionId: 'conn-1',
        modelId: 'claude-sonnet',
        thinkingLevel: 'low',
      },
      sourceName: 'Anthropic',
      label: 'Claude Sonnet',
      thinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingLevel: 'medium',
    },
  ]);

  assert.equal(result.models.length, 1);
  assert.equal(result.models[0].label, 'Claude Sonnet');
  assert.equal(result.models[0].group, 'Anthropic');
  assert.deepEqual(result.models[0].efforts, [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
  ]);
  assert.deepEqual(result.default, { model: result.models[0].id, effort: 'medium' });

  const picked = resolvePickedBackend(result.models[0].id, 'high', lookup);
  assert.deepEqual(picked, {
    kind: 'model',
    connectionId: 'conn-1',
    modelId: 'claude-sonnet',
    thinkingLevel: 'high',
  });
});

test('sample input/output mapping and error classification', () => {
  const stateless = buildMakaSampleInput({
    id: 'r1',
    session: 'sess-9',
    system: 'Be brief',
    tier: 'quick',
    maxOutputTokens: 256,
    turns: [{ role: 'user', content: 'Summarize' }],
  });
  assert.equal(stateless.sessionId, undefined);
  assert.equal(stateless.thinkingLevel, 'least');
  assert.equal(stateless.maxTokens, 256);

  const inherited = buildMakaSampleInput({
    id: 'r2',
    session: 'sess-9',
    tier: 'inherit',
    effort: 'high',
    maxOutputTokens: 512,
    turns: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'Next' },
    ],
  });
  assert.equal(inherited.sessionId, 'sess-9');
  assert.equal(inherited.thinkingLevel, 'high');
  assert.equal(inherited.messages.length, 3);

  assert.deepEqual(
    mapMakaSampleOutput({
      modelId: 'claude-sonnet',
      text: 'Done',
      finishReason: 'tool-calls',
      usage: { input_tokens: 120, output_tokens: 45 },
      durationMs: 300,
    }),
    {
      text: 'Done',
      stop: 'tools',
      model: 'claude-sonnet',
      usage: { input: 120, output: 45 },
    },
  );

  assert.equal(classifySampleError('429 rate limit exceeded'), 'rate_limited');
  assert.equal(classifySampleError('maximum context length exceeded'), 'prompt_too_large');
  assert.equal(classifySampleError('session not found'), 'session_expired');
  assert.equal(classifySampleError('no model configured'), 'unavailable');
});

test('pickServiceContract narrows service methods with least-privilege validation', async () => {
  const {
    AGENT_BRIDGE_METHODS,
    DAEMON_BRIDGE_CONTRACT,
    DAEMON_BRIDGE_METHODS,
    DAEMON_CONTRACT,
    DAEMON_UI_CONTRACT,
    DAEMON_UI_METHODS,
    pickServiceContract,
  } = await import('../src/contracts.mjs');

  assert.deepEqual(AGENT_BRIDGE_METHODS, ['models', 'sample', 'sessionCreate', 'sessionSend']);
  assert.deepEqual(Object.keys(DAEMON_BRIDGE_CONTRACT.interface.methods), DAEMON_BRIDGE_METHODS);
  assert.deepEqual(Object.keys(DAEMON_UI_CONTRACT.interface.methods), DAEMON_UI_METHODS);

  // Bridge and UI daemon method subsets are strictly disjoint.
  const bridgeSet = new Set(DAEMON_BRIDGE_METHODS);
  for (const m of DAEMON_UI_METHODS) {
    assert.equal(bridgeSet.has(m), false, 'unexpected overlap between bridge and ui daemon methods: ' + m);
  }

  assert.throws(() => pickServiceContract(DAEMON_CONTRACT, []), /at least one method/);
  assert.throws(() => pickServiceContract(DAEMON_CONTRACT, ['missing']), /does not declare/);
  assert.throws(() => pickServiceContract(DAEMON_CONTRACT, ['status', 'status']), /duplicate method/);
});

test('ToolProvider v1 parity: parallel flag and multimodal image extraction', () => {
  const normalized = normalizeToolDefinitions({
    tools: [
      { name: 'Artifact', description: 'Manage artifacts', inputSchema: { type: 'object' } },
      {
        name: 'ArtifactInspect',
        description: 'Read-only inspect',
        inputSchema: { type: 'object' },
        parallel: true,
      },
    ],
  });
  assert.equal(normalized[0].parallel, false);
  assert.equal(normalized[1].parallel, true);

  // Plain JSON result omits images key (zero overhead on non-image calls).
  const plain = unwrapToolCallResult({ ok: true, id: 'art-1' });
  assert.equal(plain.isError, false);
  assert.equal('images' in plain, false);

  // Explicit images array with data URI prefix is normalized and stripped from JSON content.
  const withExplicit = unwrapToolCallResult({
    ok: true,
    note: 'captured',
    images: [
      { data: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png', detail: 'high' },
      { data: '', mimeType: 'image/png' },
    ],
  });
  assert.equal(withExplicit.isError, false);
  assert.deepEqual(withExplicit.content, { ok: true, note: 'captured' });
  assert.deepEqual(withExplicit.images, [
    { data: 'iVBORw0KGgo=', mimeType: 'image/png', detail: 'high' },
  ]);

  // MCP-style content block array extracts image blocks while keeping text blocks intact.
  const withBlocks = unwrapToolCallResult({
    content: [
      { type: 'text', text: 'Slide 1 preview' },
      { type: 'image', data: 'AAAA', mediaType: 'image/webp', detail: 'low' },
      { type: 'image', data: 'PHN2Zz48L3N2Zz4=', mimeType: 'image/svg+xml' },
    ],
  });
  assert.deepEqual(withBlocks.content, {
    content: [
      { type: 'text', text: 'Slide 1 preview' },
      { type: 'image', data: 'PHN2Zz48L3N2Zz4=', mimeType: 'image/svg+xml' },
    ],
  });
  assert.deepEqual(withBlocks.images, [
    { data: 'AAAA', mimeType: 'image/webp', detail: 'low' },
  ]);

  // Ultra thinking level is accepted in sample.create.
  const ultraSample = buildMakaSampleInput({
    tier: 'complex',
    effort: 'ultra',
    turns: [{ role: 'user', content: 'Analyze deeply' }],
  });
  assert.equal(ultraSample.thinkingLevel, 'ultra');
});

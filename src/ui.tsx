import {
  Clipboard,
  Scroll,
  Text,
  View,
  WebView,
  cleanup,
  colorScheme,
  computed,
  effect,
  openUrl,
  platform,
  signal,
  type JSX,
  type WebViewRef,
} from 'nsh';
import { Button, Input } from 'nsh/base';
import {
  OpenArtifactsToolCard,
  resolvePalette,
  type UiToolkit,
  type UiToolPropsLike,
} from './tool-cards';

interface DaemonStatus {
  state: 'connected' | 'disconnected';
  connected: boolean;
  daemonVersion?: string | null;
  command?: string | null;
  lastError?: string | null;
  openPolicy?: 'auto' | 'browser';
  hasWebViewViewer?: boolean;
}

interface ArtifactSummary {
  id: string;
  url: string;
  title: string;
  type: string;
  root: string;
  viewUrl: string;
  updatedAt: string;
  remote: boolean;
}

interface OpenedView {
  url: string;
  view_url: string;
  embed_url?: string;
  view?: string;
  title?: string;
  remote?: { type: string; origins: string[] };
}

interface OpenArtifactsRouteParams {
  uri?: string;
  title?: string;
  viewUrl?: string;
  opened?: OpenedView;
}

interface UiService {
  query(method: string, input: unknown): Promise<unknown>;
  subscribe(method: string, input: unknown): Promise<{ next(): Promise<unknown | null>; close(): Promise<void> }>;
  mutation(method: string, input: unknown): Promise<{ operationId: string; reply: unknown }>;
}

interface StageHandle {
  setTabMeta(meta: { title: string; icon?: string; badge?: string }): void;
  open(target: unknown): boolean;
  close(): void;
  prompt(input: { text?: string; mode: 'insert' | 'send' }): boolean;
  publishActiveContext(ctx: {
    kind: string;
    id: string;
    title: string;
    uri?: string;
  } | null): void;
}

interface StageViewProps {
  sessionId: string | null;
  tabKey: string;
  params: () => OpenArtifactsRouteParams | undefined;
  active: () => boolean;
  stage: StageHandle;
}

interface UiContext {
  instance: string[];
  services: Readonly<Record<string, readonly UiService[]>>;
  ui?: UiToolkit;
  openStage(id: string, options?: { tabKey?: string; params?: unknown; sessionId?: string | null }): void;
}

function unwrapMutationValue<T>(op: { reply?: unknown } | null | undefined): T | null {
  const reply = op?.reply as
    | {
        receipt?: {
          kind?: string;
          outcome?: { kind?: string; result?: { kind?: string; value?: T; diagnostic?: string } };
          diagnostic?: string;
        };
      }
    | undefined;
  const receipt = reply?.receipt;
  if (!receipt) return null;
  if (receipt.kind === 'recorded' && receipt.outcome?.kind === 'returned') {
    const result = receipt.outcome.result;
    if (result?.kind === 'success') {
      return result.value ?? null;
    }
    if (result?.kind === 'failure') {
      throw new Error(result.diagnostic || 'operation failed');
    }
  }
  throw new Error(receipt.diagnostic || 'operation did not return a value');
}

function extractArtifactId(uriOrId: string): string | null {
  const trimmed = uriOrId.trim();
  if (!trimmed) return null;
  const schemeMatch = /^open-artifacts?:\/\/(?:artifact\/)?([^/?#]+)/i.exec(trimmed);
  if (schemeMatch?.[1]) {
    try {
      return decodeURIComponent(schemeMatch[1]);
    } catch {
      return schemeMatch[1];
    }
  }
  const pathMatch = /\/a\/([^/?#]+)/.exec(trimmed);
  if (pathMatch?.[1]) {
    try {
      return decodeURIComponent(pathMatch[1]);
    } catch {
      return pathMatch[1];
    }
  }
  return !trimmed.includes('://') && !trimmed.includes('/') ? trimmed : null;
}

function canonicalUri(uriOrId: string): string {
  const id = extractArtifactId(uriOrId);
  return id ? `open-artifacts://artifact/${encodeURIComponent(id)}` : uriOrId.trim();
}

function palette(ui?: UiToolkit) {
  return resolvePalette(ui);
}

function formatUpdatedAt(raw: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return raw;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function activate(context: UiContext) {
  const daemon = context.services.daemon?.[0] ?? null;
  const pal = () => palette(context.ui);
  const stageTarget = { path: [...context.instance], id: 'open-artifacts' };
  const viewerId = `ui-${Math.random().toString(36).slice(2, 10)}`;

  const status = signal<DaemonStatus>({ state: 'disconnected', connected: false });
  const artifacts = signal<ArtifactSummary[]>([]);
  const listError = signal<string | null>(null);
  const webviewAvailable = signal<boolean>(false);
  const webviewChecked = signal<boolean>(false);

  const activeStages = new Map<string, StageHandle>();
  let disposed = false;
  let activeSub: { next(): Promise<unknown | null>; close(): Promise<void> } | null = null;
  let listInflight: Promise<void> | null = null;

  async function refreshArtifacts() {
    if (!daemon || disposed) return;
    if (listInflight) return listInflight;
    listInflight = (async () => {
      try {
        const res = (await daemon.query('listArtifacts', {})) as {
          artifacts?: ArtifactSummary[];
          status?: DaemonStatus;
          error?: string;
        };
        if (disposed) return;
        if (res?.status) status.set(res.status);
        if (Array.isArray(res?.artifacts)) {
          artifacts.set(res.artifacts);
          listError.set(res.error ?? null);
        } else if (res?.error) {
          listError.set(res.error);
        }
      } catch (err) {
        if (!disposed) {
          listError.set(String((err as Error)?.message ?? err));
        }
      } finally {
        listInflight = null;
      }
    })();
    return listInflight;
  }

  async function probeWebView(): Promise<boolean> {
    if (platform.idiom === 'terminal') {
      webviewAvailable.set(false);
      webviewChecked.set(true);
      return false;
    }
    try {
      const available =
        typeof (WebView as unknown as { available?: () => Promise<boolean> }).available === 'function'
          ? Boolean(await (WebView as unknown as { available: () => Promise<boolean> }).available())
          : false;
      webviewAvailable.set(available);
      webviewChecked.set(true);
      return available;
    } catch {
      webviewAvailable.set(false);
      webviewChecked.set(true);
      return false;
    }
  }

  async function reportCapability(active: boolean) {
    if (!daemon) return;
    await daemon
      .mutation('reportUiCap', {
        viewerId,
        webview: webviewAvailable(),
        active,
      })
      .catch(() => {});
  }

  async function handleUiEvent(ev: Record<string, unknown>) {
    if (!ev || ev.kind === 'heartbeat') return;
    if (ev.kind === 'status' && ev.status && typeof ev.status === 'object') {
      const prevConnected = status().connected;
      const nextStatus = ev.status as DaemonStatus;
      status.set(nextStatus);
      if (nextStatus.connected && (!prevConnected || artifacts().length === 0)) {
        void refreshArtifacts();
      }
      return;
    }
    if (ev.kind === 'library_event') {
      void refreshArtifacts();
      return;
    }
    if (ev.kind === 'host_open') {
      const requestId = typeof ev.requestId === 'string' ? ev.requestId : '';
      const params = (ev.params ?? {}) as OpenedView & { session?: string | null };
      if (!webviewChecked()) {
        await probeWebView();
      }
      const canEmbed = webviewAvailable() && !params.remote && Boolean(params.embed_url || params.view_url);
      if (canEmbed && params.url) {
        const uri = canonicalUri(params.url);
        context.openStage('open-artifacts', {
          tabKey: uri,
          params: {
            uri,
            title: params.title,
            viewUrl: params.view_url,
            opened: params,
          },
          sessionId: params.session ?? null,
        });
        await daemon?.mutation('replyOpen', { requestId, opened: true }).catch(() => {});
      } else {
        await daemon?.mutation('replyOpen', { requestId, opened: false }).catch(() => {});
      }
      return;
    }
    if (ev.kind === 'shell_event') {
      const params = (ev.params ?? {}) as {
        view?: string;
        event?: { openArtifacts?: string; url?: string; text?: string };
      };
      const shellEv = params.event;
      if (!shellEv) return;
      if (shellEv.openArtifacts === 'open_external' && typeof shellEv.url === 'string') {
        if (/^https?:\/\//i.test(shellEv.url)) {
          void openUrl(shellEv.url).catch(() => {});
        }
      } else if (shellEv.openArtifacts === 'comment_summon' && typeof shellEv.text === 'string') {
        const handle = params.view ? activeStages.get(params.view) : undefined;
        handle?.prompt({ text: shellEv.text, mode: 'insert' });
      } else if (shellEv.openArtifacts === 'close' && params.view) {
        activeStages.get(params.view)?.close();
      }
    }
  }

  async function runUiSubscription() {
    if (!daemon) return;
    while (!disposed) {
      try {
        const sub = await daemon.subscribe('uiEvents', {});
        activeSub = sub;
        while (!disposed) {
          const ev = await sub.next();
          if (ev === null) break;
          await handleUiEvent(ev as Record<string, unknown>);
        }
      } catch {
        // Retry cleanly on host restart or transient disconnect.
      } finally {
        if (activeSub) {
          const s = activeSub;
          activeSub = null;
          await s.close().catch(() => {});
        }
      }
      if (!disposed) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  void probeWebView().then(() => {
    if (!disposed) {
      void reportCapability(true);
      void refreshArtifacts();
    }
  });
  void runUiSubscription();

  function OpenArtifactsStageView(stageProps: StageViewProps): JSX.Element {
    const query = signal('');
    const selectedUri = signal<string | null>(
      stageProps.params()?.uri ? canonicalUri(stageProps.params()!.uri!) : null,
    );
    const openedView = signal<OpenedView | null>(stageProps.params()?.opened ?? null);
    const viewLoading = signal(false);
    const viewError = signal<string | null>(null);
    const copied = signal(false);
    let webRef: WebViewRef | null = null;
    let lastOpenedKey = stageProps.params()?.opened ? canonicalUri(stageProps.params()!.uri ?? '') : '';

    effect(() => {
      const p = stageProps.params();
      if (p?.uri) {
        const uri = canonicalUri(p.uri);
        selectedUri.set(uri);
        if (p.opened) {
          openedView.set(p.opened);
          lastOpenedKey = uri;
          viewError.set(null);
          viewLoading.set(false);
        }
      }
    });

    async function loadView(uri: string) {
      if (!daemon) {
        viewError.set('Open Artifacts daemon service is unavailable');
        return;
      }
      viewLoading.set(true);
      viewError.set(null);
      try {
        const op = await daemon.mutation('openView', { url: uri });
        const result = unwrapMutationValue<OpenedView>(op);
        if (result) {
          openedView.set(result);
        }
      } catch (err) {
        viewError.set(String((err as Error)?.message ?? err));
      } finally {
        viewLoading.set(false);
      }
    }

    effect(() => {
      const uri = selectedUri();
      if (!uri) {
        openedView.set(null);
        viewError.set(null);
        lastOpenedKey = '';
        stageProps.stage.setTabMeta({ title: 'Open Artifacts', icon: 'mosaic' });
        stageProps.stage.publishActiveContext(null);
        return;
      }
      if (lastOpenedKey !== uri) {
        lastOpenedKey = uri;
        void loadView(uri);
      }
    });

    effect(() => {
      const uri = selectedUri();
      const view = openedView();
      if (!uri) return;
      const fromList = artifacts().find((a) => canonicalUri(a.url) === uri);
      const title =
        view?.title || stageProps.params()?.title || fromList?.title || extractArtifactId(uri) || 'Artifact';
      stageProps.stage.setTabMeta({ title, icon: 'mosaic' });
      stageProps.stage.publishActiveContext({
        kind: 'open-artifact',
        id: extractArtifactId(uri) ?? uri,
        title,
        uri,
      });
    });

    effect(() => {
      const view = openedView();
      const ticket = view?.view;
      if (!ticket || !daemon) return;
      activeStages.set(ticket, stageProps.stage);
      const scheme = colorScheme() === 'light' ? 'light' : 'dark';
      void daemon
        .mutation('shellCommand', {
          view: ticket,
          command: {
            openArtifacts: 'host_hello',
            caps: {
              sessions: true,
              toolbar: true,
              switcher: true,
            },
            agentName: 'Maka',
            harness: 'maka',
            protocol: 1,
            theme: { scheme },
          },
        })
        .catch(() => {});
      cleanup(() => {
        if (activeStages.get(ticket) === stageProps.stage) {
          activeStages.delete(ticket);
        }
      });
    });

    const filteredArtifacts = computed(() => {
      const q = query().trim().toLowerCase();
      const list = artifacts();
      if (!q) return list;
      return list.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.type.toLowerCase().includes(q) ||
          item.id.toLowerCase().includes(q),
      );
    });

    const currentArtifact = computed(() => {
      const uri = selectedUri();
      if (!uri) return null;
      return artifacts().find((a) => canonicalUri(a.url) === uri) ?? null;
    });

    const currentTitle = computed(() => {
      const view = openedView();
      const item = currentArtifact();
      const uri = selectedUri();
      return (
        view?.title ||
        item?.title ||
        stageProps.params()?.title ||
        (uri ? extractArtifactId(uri) : null) ||
        'Open Artifacts'
      );
    });

    const externalUrl = computed(() => {
      const view = openedView();
      return view?.view_url || currentArtifact()?.viewUrl || stageProps.params()?.viewUrl || '';
    });

    const embedSrc = computed(() => {
      const view = openedView();
      if (!webviewAvailable() || view?.remote) return '';
      return view?.embed_url || view?.view_url || '';
    });

    const copyExternalUrl = () => {
      const target = externalUrl() || selectedUri() || '';
      if (!target) return;
      void Clipboard.writeText(target).then(() => {
        copied.set(true);
        context.ui?.toast({ tone: 'info', message: 'Artifact URL copied' });
        setTimeout(() => copied.set(false), 1500);
      });
    };

    const launchExternal = () => {
      const target = externalUrl();
      if (target && /^https?:\/\//i.test(target)) {
        void openUrl(target).catch(() => {});
      }
    };

    return (
      <View style={{ flex: 1, minHeight: 0, backgroundColor: pal().bg }}>
        <If
          when={selectedUri() !== null}
          else={
            <View style={{ flex: 1, minHeight: 0 }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: pal().line,
                }}
              >
                <Input
                  value={query()}
                  onChange={({ value }) => query.set(value)}
                  placeholder="Filter artifacts..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 30,
                    paddingHorizontal: 10,
                    borderRadius: 6,
                    backgroundColor: pal().surface,
                    color: pal().text,
                    fontSize: 13,
                  }}
                />
                <If when={!status().connected}>
                  <Text style={{ fontSize: 12, color: pal().warn }}>
                    {status().lastError ? 'Disconnected' : 'Connecting...'}
                  </Text>
                </If>
              </View>

              <If when={Boolean(listError() || (!status().connected && status().lastError))}>
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: pal().line,
                    backgroundColor: pal().surface,
                  }}
                >
                  <Text style={{ fontSize: 12, color: pal().error }}>
                    {listError() || status().lastError || ''}
                  </Text>
                </View>
              </If>

              <Scroll style={{ flex: 1 }}>
                <View style={{ padding: 10, gap: 4 }}>
                  <If
                    when={filteredArtifacts().length > 0}
                    else={
                      <View style={{ padding: 24, alignItems: 'center' }}>
                        <Text style={{ fontSize: 13, color: pal().muted }}>
                          {status().connected ? 'No artifacts' : 'Waiting for Open Artifacts daemon'}
                        </Text>
                      </View>
                    }
                  >
                    <Each of={filteredArtifacts()} key={(item) => item.id}>
                      {(item) => (
                        <Button
                          accessibilityLabel={item().title}
                          onPress={() => selectedUri.set(canonicalUri(item().url))}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                            borderRadius: 8,
                            backgroundColor: pal().surface,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: '500',
                                color: pal().text,
                                numberOfLines: 1,
                              }}
                            >
                              {item().title}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                color: pal().muted,
                                numberOfLines: 1,
                              }}
                            >
                              {[item().type, formatUpdatedAt(item().updatedAt)]
                                .filter(Boolean)
                                .join(' · ')}
                            </Text>
                          </View>
                          <If when={Boolean(item().viewUrl && !webviewAvailable())}>
                            <Text style={{ fontSize: 11, color: pal().accent }}>
                              Open
                            </Text>
                          </If>
                        </Button>
                      )}
                    </Each>
                  </If>
                </View>
              </Scroll>
            </View>
          }
        >
          <View style={{ flex: 1, minHeight: 0 }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderBottomColor: pal().line,
              }}
            >
              <Button
                accessibilityLabel="Back to library"
                onPress={() => selectedUri.set(null)}
                style={{
                  height: 26,
                  paddingHorizontal: 8,
                  borderRadius: 6,
                  backgroundColor: pal().surface,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 12, color: pal().secondary }}>Library</Text>
              </Button>

              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 13,
                  fontWeight: '500',
                  color: pal().text,
                  numberOfLines: 1,
                }}
              >
                {currentTitle()}
              </Text>

              <If when={Boolean(externalUrl())}>
                <Button
                  accessibilityLabel="Copy artifact URL"
                  onPress={copyExternalUrl}
                  style={{
                    height: 26,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    backgroundColor: pal().surface,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontSize: 12, color: pal().secondary }}>
                    {copied() ? 'Copied' : 'Copy URL'}
                  </Text>
                </Button>
              </If>

              <If when={Boolean(externalUrl())}>
                <Button
                  accessibilityLabel="Open in browser"
                  onPress={launchExternal}
                  style={{
                    height: 26,
                    paddingHorizontal: 9,
                    borderRadius: 6,
                    backgroundColor: pal().accentBg,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontSize: 12, color: pal().accent }}>Browser</Text>
                </Button>
              </If>
            </View>

            <If
              when={Boolean(embedSrc())}
              else={
                <View style={{ flex: 1, padding: 20, gap: 12 }}>
                  <If when={viewLoading()}>
                    <Text style={{ fontSize: 13, color: pal().muted }}>
                      Loading artifact...
                    </Text>
                  </If>
                  <If when={Boolean(viewError())}>
                    <Text style={{ fontSize: 13, color: pal().error }}>
                      {viewError() || ''}
                    </Text>
                  </If>
                  <If when={!viewLoading() && !viewError()}>
                    <View
                      style={{
                        padding: 16,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: pal().line,
                        backgroundColor: pal().surface,
                        gap: 8,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 15,
                          fontWeight: '600',
                          color: pal().text,
                        }}
                      >
                        {currentTitle()}
                      </Text>
                      <If when={Boolean(currentArtifact()?.type)}>
                        <Text style={{ fontSize: 12, color: pal().secondary }}>
                          {currentArtifact()?.type || ''}
                        </Text>
                      </If>
                      <Text style={{ fontSize: 12, color: pal().muted }}>
                        {externalUrl() || selectedUri() || ''}
                      </Text>
                      <If when={Boolean(externalUrl())}>
                        <View style={{ flexDirection: 'row', gap: 8, paddingTop: 4 }}>
                          <Button
                            accessibilityLabel="Open artifact in browser"
                            onPress={launchExternal}
                            style={{
                              height: 30,
                              paddingHorizontal: 12,
                              borderRadius: 6,
                              backgroundColor: pal().accentBg,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Text style={{ fontSize: 12, color: pal().accent }}>
                              Open in Browser
                            </Text>
                          </Button>
                        </View>
                      </If>
                    </View>
                  </If>
                </View>
              }
            >
              <WebView
                ref={(node) => {
                  webRef = node;
                }}
                src={embedSrc()}
                style={{ flex: 1, minHeight: 0 }}
              />
            </If>
          </View>
        </If>
      </View>
    );
  }

  return {
    exports: {
      'open-artifacts': {
        kind: 'stage',
        render(stageProps: StageViewProps) {
          return <OpenArtifactsStageView {...stageProps} />;
        },
        async search(query: string) {
          if (artifacts().length === 0 && daemon) {
            await refreshArtifacts();
          }
          const q = query.trim().toLowerCase();
          return artifacts()
            .filter(
              (item) =>
                !q ||
                item.title.toLowerCase().includes(q) ||
                item.type.toLowerCase().includes(q) ||
                item.id.toLowerCase().includes(q),
            )
            .slice(0, 8)
            .map((item) => {
              const uri = canonicalUri(item.url);
              return {
                id: `open-artifact:${item.id}`,
                title: item.title,
                detail: item.type || 'Open Artifact',
                icon: 'mosaic',
                route: {
                  target: stageTarget,
                  tabKey: uri,
                  params: {
                    uri,
                    title: item.title,
                    viewUrl: item.viewUrl,
                  },
                },
              };
            });
        },
      },
      'open-artifacts-library': {
        kind: 'command',
        run() {
          context.openStage('open-artifacts');
        },
      },
      'tool-artifact': {
        kind: 'tool_renderer',
        render(toolProps: UiToolPropsLike) {
          return (
            <OpenArtifactsToolCard
              {...toolProps}
              kind="artifact"
              openArtifact={({ uri, title, viewUrl, sessionId }) => {
                context.openStage('open-artifacts', {
                  tabKey: uri,
                  sessionId: sessionId ?? undefined,
                  params: { uri, title, viewUrl },
                });
              }}
            />
          );
        },
      },
      'tool-artifact-data': {
        kind: 'tool_renderer',
        render(toolProps: UiToolPropsLike) {
          return (
            <OpenArtifactsToolCard
              {...toolProps}
              kind="data"
              openArtifact={({ uri, title, viewUrl, sessionId }) => {
                context.openStage('open-artifacts', {
                  tabKey: uri,
                  sessionId: sessionId ?? undefined,
                  params: { uri, title, viewUrl },
                });
              }}
            />
          );
        },
      },
      'tool-artifact-comments': {
        kind: 'tool_renderer',
        render(toolProps: UiToolPropsLike) {
          return (
            <OpenArtifactsToolCard
              {...toolProps}
              kind="comments"
              openArtifact={({ uri, title, viewUrl, sessionId }) => {
                context.openStage('open-artifacts', {
                  tabKey: uri,
                  sessionId: sessionId ?? undefined,
                  params: { uri, title, viewUrl },
                });
              }}
            />
          );
        },
      },
    },
    dispose() {
      disposed = true;
      void reportCapability(false);
      if (activeSub) {
        const s = activeSub;
        activeSub = null;
        void s.close().catch(() => {});
      }
      activeStages.clear();
    },
  };
}

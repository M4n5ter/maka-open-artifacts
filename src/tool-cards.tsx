import { Text, View, colorScheme, signal, type JSX } from 'nsh';
import { Button } from 'nsh/base';

export interface UiThemeColors {
  readonly background: string;
  readonly surface: string;
  readonly raised: string;
  readonly text: string;
  readonly secondary: string;
  readonly muted: string;
  readonly accent: string;
  readonly accentHover: string;
  readonly accentText: string;
  readonly onAccent: string;
  readonly action: string;
  readonly actionHover: string;
  readonly onAction: string;
  readonly brand: string;
  readonly warning: string;
  readonly danger: string;
  readonly line: string;
  readonly lineSoft: string;
  readonly pressed: string;
  readonly sidebar: string;
  readonly success: string;
  readonly added: string;
  readonly removed: string;
  readonly scrim: string;
  readonly shadow: string;
  readonly chrome: string;
  readonly panel: string;
  readonly sheet: string;
  readonly card: string;
  readonly cardRaised: string;
  readonly floating: string;
  readonly floatingRaised: string;
}

export interface UiTheme {
  isDark(): boolean;
  readonly colors: UiThemeColors;
  radius(n: number): number;
  lineWidth(): number;
}

export interface UiToastOptions {
  readonly tone?: 'danger' | 'warning' | 'info';
  readonly title?: string;
  readonly message: string;
  readonly durationMs?: number;
}

export interface UiIconProps {
  readonly size?: number;
  readonly color?: string | (() => string);
  readonly filled?: boolean;
}

export interface UiToolkit {
  readonly theme: UiTheme;
  icon(name: string, props?: UiIconProps): JSX.Element;
  toast(input: UiToastOptions): void;
}

export interface HistoryToolLike {
  readonly call?: {
    readonly name?: string;
    readonly presentation?: string | null;
  };
  readonly result?: {
    readonly settlement?: string;
    readonly isError?: boolean;
  };
}

export interface UiToolPropsLike {
  readonly context: { readonly ui?: UiToolkit };
  readonly field: 'arguments' | 'result';
  readonly value: unknown;
  readonly sessionId: string;
  readonly through: number;
  readonly tool: HistoryToolLike;
  userScroll(): void;
}

export type OpenArtifactsToolKind = 'artifact' | 'data' | 'comments';

export interface OpenArtifactHandler {
  (input: { uri: string; title?: string; viewUrl?: string; sessionId?: string | null }): void;
}

export interface ResolvedPalette {
  readonly isDark: boolean;
  readonly bg: string;
  readonly sheet: string;
  readonly surface: string;
  readonly surfaceHover: string;
  readonly line: string;
  readonly lineSoft: string;
  readonly text: string;
  readonly secondary: string;
  readonly muted: string;
  readonly accent: string;
  readonly accentBg: string;
  readonly success: string;
  readonly warn: string;
  readonly error: string;
  readonly radius: (n: number) => number;
  readonly lineWidth: number;
}

export function resolvePalette(ui?: UiToolkit): ResolvedPalette {
  if (ui?.theme) {
    const c = ui.theme.colors;
    const dark = ui.theme.isDark();
    return {
      isDark: dark,
      bg: c.background,
      sheet: c.sheet,
      surface: c.card,
      surfaceHover: c.pressed,
      line: c.line,
      lineSoft: c.lineSoft,
      text: c.text,
      secondary: c.secondary,
      muted: c.muted,
      accent: c.accentText,
      accentBg: dark ? 'rgba(108, 188, 240, 0.14)' : 'rgba(37, 99, 235, 0.10)',
      success: c.success,
      warn: c.warning,
      error: c.danger,
      radius: (n: number) => ui.theme.radius(n),
      lineWidth: ui.theme.lineWidth(),
    };
  }
  const dark = colorScheme() !== 'light';
  return dark
    ? {
        isDark: true,
        bg: '#111418',
        sheet: '#1d2025',
        surface: '#21252b',
        surfaceHover: '#2b3037',
        line: '#eef1f51c',
        lineSoft: '#eef1f512',
        text: '#eef1f5',
        secondary: '#c3c9d1',
        muted: '#8e97a2',
        accent: '#6cbcf0',
        accentBg: 'rgba(108, 188, 240, 0.14)',
        success: '#9bd5a5',
        warn: '#e7b86b',
        error: '#f48a8a',
        radius: (n: number) => n,
        lineWidth: 1,
      }
    : {
        isDark: false,
        bg: '#ffffff',
        sheet: '#ffffff',
        surface: '#f3f5f7',
        surfaceHover: '#e9ecf0',
        line: '#12161c17',
        lineSoft: '#12161c0f',
        text: '#12161c',
        secondary: '#3d444e',
        muted: '#5f6772',
        accent: '#2563eb',
        accentBg: 'rgba(37, 99, 235, 0.10)',
        success: '#2c7a4b',
        warn: '#b45309',
        error: '#dc2626',
        radius: (n: number) => n,
        lineWidth: 1,
      };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function extractId(uriOrId: string): string | null {
  const trimmed = uriOrId.trim();
  if (!trimmed) return null;
  const scheme = /^open-artifacts?:\/\/(?:artifact\/)?([^/?#]+)/i.exec(trimmed);
  if (scheme?.[1]) {
    try {
      return decodeURIComponent(scheme[1]);
    } catch {
      return scheme[1];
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

function toCanonicalUri(uriOrId: string): string {
  const id = extractId(uriOrId);
  return id ? `open-artifacts://artifact/${encodeURIComponent(id)}` : uriOrId.trim();
}

function unwrapEnvelope(
  value: unknown,
  isError: boolean,
): { kind: 'error'; message: string } | { kind: 'ok'; value: unknown } {
  const obj = asRecord(value);
  if (obj?.kind === 'failed') {
    return { kind: 'error', message: asString(obj.message) || 'Tool call failed' };
  }
  const inner = obj?.kind === 'completed' && 'value' in obj ? obj.value : value;
  const innerObj = asRecord(inner);
  if (innerObj) {
    const errField = innerObj.error;
    if (typeof errField === 'string' && errField.trim()) {
      return { kind: 'error', message: errField.trim() };
    }
    const errObj = asRecord(errField);
    if (errObj) {
      const msg = asString(errObj.message) || asString(errObj.code);
      if (msg) return { kind: 'error', message: msg };
    }
    if (innerObj.isError === true || innerObj.is_error === true) {
      const msg =
        asString(innerObj.message) ||
        asString(innerObj.diagnostic) ||
        asString(innerObj.text) ||
        'Tool call failed';
      return { kind: 'error', message: msg };
    }
  }
  if (isError) {
    if (typeof inner === 'string' && inner.trim()) return { kind: 'error', message: inner.trim() };
    if (innerObj) {
      const msg = asString(innerObj.message) || asString(innerObj.diagnostic);
      if (msg) return { kind: 'error', message: msg };
    }
    return { kind: 'error', message: 'Tool call failed' };
  }
  return { kind: 'ok', value: inner };
}

function formatJsonCompact(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

interface ParsedArtifactRef {
  readonly id: string;
  readonly uri: string;
  readonly title: string;
  readonly type: string;
  readonly viewUrl: string;
  readonly version: string;
  readonly files: readonly string[];
  readonly status: string;
}

function parseArtifactRef(raw: unknown): ParsedArtifactRef | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const nested = asRecord(obj.artifact);
  const src = nested ?? obj;
  const rawUrl =
    asString(src.url) ||
    asString(src.uri) ||
    asString(src.view_url) ||
    asString(src.viewUrl) ||
    asString(obj.url) ||
    asString(obj.view_url) ||
    asString(obj.viewUrl);
  const id = asString(src.id) || (rawUrl ? extractId(rawUrl) ?? '' : '');
  const uri = rawUrl ? toCanonicalUri(rawUrl) : id ? toCanonicalUri(id) : '';
  if (!uri && !asString(src.title)) return null;
  const viewUrl =
    asString(src.view_url) ||
    asString(src.viewUrl) ||
    asString(obj.view_url) ||
    asString(obj.viewUrl) ||
    (rawUrl.startsWith('http://') || rawUrl.startsWith('https://') ? rawUrl : '');
  const title = asString(src.title) || asString(obj.title) || id || 'Artifact';
  const type = asString(src.type) || asString(obj.type);
  const version = asString(src.version) || asString(obj.version) || asString(obj.etag);
  const status = asString(obj.status) || asString(src.status);
  let files: string[] = [];
  const rawFiles = obj.files ?? src.files;
  if (Array.isArray(rawFiles)) {
    files = rawFiles
      .map((f) => (typeof f === 'string' ? f : asString(asRecord(f)?.path)))
      .filter(Boolean);
  } else if (asRecord(rawFiles)) {
    files = Object.keys(asRecord(rawFiles)!);
  }
  return { id, uri, title, type, viewUrl, version, files, status };
}

function Pill(props: {
  ui?: UiToolkit;
  label: string;
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
}) {
  const p = () => resolvePalette(props.ui);
  const textColor = () => {
    const pal = p();
    switch (props.tone) {
      case 'accent':
        return pal.accent;
      case 'success':
        return pal.success;
      case 'warning':
        return pal.warn;
      case 'danger':
        return pal.error;
      default:
        return pal.secondary;
    }
  };
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: p().lineWidth,
        borderColor: p().line,
        backgroundColor: props.tone === 'accent' ? p().accentBg : p().bg,
      }}
    >
      <Text style={[{ fontSize: 11, lineHeight: 15, color: textColor() }, { userSelect: 'none' }]}>
        {props.label}
      </Text>
    </View>
  );
}

function ErrorNotice(props: { ui?: UiToolkit; message: string }) {
  const p = () => resolvePalette(props.ui);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: p().radius(8),
        borderWidth: p().lineWidth,
        borderColor: p().error,
        backgroundColor: p().surface,
      }}
    >
      <If when={Boolean(props.ui)}>
        {props.ui?.icon('warning', { size: 14, color: () => resolvePalette(props.ui).error })}
      </If>
      <Text style={[{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: p().error }, { userSelect: 'text' }]}>
        {props.message}
      </Text>
    </View>
  );
}

function OpenStageButton(props: {
  ui?: UiToolkit;
  label?: string;
  onPress: () => void;
}) {
  const p = () => resolvePalette(props.ui);
  return (
    <Button
      accessibilityLabel={props.label ?? 'Open artifact'}
      onPress={props.onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 24,
        paddingHorizontal: 8,
        borderRadius: p().radius(6),
        backgroundColor: p().accentBg,
        justifyContent: 'center',
      }}
    >
      <If when={Boolean(props.ui)}>
        {props.ui?.icon('expand', { size: 11, color: () => resolvePalette(props.ui).accent })}
      </If>
      <Text style={[{ fontSize: 11, fontWeight: '500', color: p().accent }, { userSelect: 'none' }]}>
        {props.label ?? 'Open'}
      </Text>
    </Button>
  );
}

function ArtifactHeaderCard(props: {
  ui?: UiToolkit;
  title: string;
  subtitle?: string;
  badge?: string;
  statusBadge?: string;
  statusTone?: 'default' | 'accent' | 'success' | 'warning';
  onOpen?: () => void;
}) {
  const p = () => resolvePalette(props.ui);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: p().radius(8),
        borderWidth: p().lineWidth,
        borderColor: p().lineSoft,
        backgroundColor: p().bg,
      }}
    >
      <If when={Boolean(props.ui)}>
        <View
          style={{
            width: 26,
            height: 26,
            borderRadius: p().radius(6),
            backgroundColor: p().surface,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {props.ui?.icon('mosaic', { size: 15, color: () => resolvePalette(props.ui).accent })}
        </View>
      </If>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Text
            style={[
              {
                fontSize: 13,
                fontWeight: '500',
                lineHeight: 18,
                color: p().text,
                flexShrink: 1,
                numberOfLines: 1,
              },
              { userSelect: 'text' },
            ]}
          >
            {props.title}
          </Text>
          <If when={Boolean(props.badge)}>
            <Pill ui={props.ui} label={props.badge!} />
          </If>
          <If when={Boolean(props.statusBadge)}>
            <Pill ui={props.ui} label={props.statusBadge!} tone={props.statusTone ?? 'success'} />
          </If>
        </View>
        <If when={Boolean(props.subtitle)}>
          <Text
            style={[
              { fontSize: 11, lineHeight: 15, color: p().muted, numberOfLines: 1 },
              { userSelect: 'text' },
            ]}
          >
            {props.subtitle!}
          </Text>
        </If>
      </View>
      <If when={Boolean(props.onOpen)}>
        <OpenStageButton ui={props.ui} onPress={() => props.onOpen?.()} />
      </If>
    </View>
  );
}

const PREVIEW_MAX_LINES = 8;

function CollapsiblePreview(props: { ui?: UiToolkit; content: string; mono?: boolean }) {
  const expanded = signal(false);
  const p = () => resolvePalette(props.ui);
  const lines = () => props.content.split('\n');
  const overflow = () => lines().length > PREVIEW_MAX_LINES;
  const visibleText = () =>
    expanded() || !overflow()
      ? props.content
      : lines().slice(0, PREVIEW_MAX_LINES).join('\n');

  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: p().radius(8),
        borderWidth: p().lineWidth,
        borderColor: p().lineSoft,
        backgroundColor: p().bg,
        gap: 6,
      }}
    >
      <Text
        style={[
          {
            fontFamily: props.mono ? 'monospace' : undefined,
            fontSize: 12,
            lineHeight: 17,
            color: p().secondary,
          },
          { userSelect: 'text' },
        ]}
      >
        {visibleText()}
      </Text>
      <If when={overflow()}>
        <Button
          accessibilityLabel={expanded() ? 'Collapse preview' : 'Expand preview'}
          onPress={() => expanded.set(!expanded())}
          style={{
            alignSelf: 'flex-start',
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: p().radius(5),
            backgroundColor: p().surface,
          }}
        >
          <Text style={[{ fontSize: 11, color: p().accent }, { userSelect: 'none' }]}>
            {expanded()
              ? 'Show less'
              : `Show ${lines().length - PREVIEW_MAX_LINES} more lines`}
          </Text>
        </Button>
      </If>
    </View>
  );
}

function ActionSummaryRow(props: {
  ui?: UiToolkit;
  icon: string;
  action?: string;
  primary?: string;
  detail?: string;
  onOpen?: () => void;
}) {
  const p = () => resolvePalette(props.ui);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: p().radius(8),
        backgroundColor: p().bg,
        borderWidth: p().lineWidth,
        borderColor: p().lineSoft,
        minWidth: 0,
      }}
    >
      <If when={Boolean(props.ui)}>
        {props.ui?.icon(props.icon, { size: 13, color: () => resolvePalette(props.ui).muted })}
      </If>
      <If when={Boolean(props.action)}>
        <Pill ui={props.ui} label={props.action!} tone="accent" />
      </If>
      <If when={Boolean(props.primary)}>
        <Text
          style={[
            {
              fontSize: 12,
              fontWeight: '500',
              color: p().text,
              flexShrink: 1,
              numberOfLines: 1,
            },
            { userSelect: 'text' },
          ]}
        >
          {props.primary!}
        </Text>
      </If>
      <If when={Boolean(props.detail)}>
        <Text
          style={[
            {
              fontSize: 11,
              color: p().muted,
              flex: 1,
              minWidth: 0,
              numberOfLines: 1,
            },
            { userSelect: 'text' },
          ]}
        >
          {props.detail!}
        </Text>
      </If>
      <If when={Boolean(props.onOpen)}>
        <OpenStageButton ui={props.ui} onPress={() => props.onOpen?.()} />
      </If>
    </View>
  );
}

export function OpenArtifactsToolCard(
  props: UiToolPropsLike & {
    readonly kind: OpenArtifactsToolKind;
    readonly openArtifact: OpenArtifactHandler;
  },
) {
  const ui = props.context.ui;
  const p = () => resolvePalette(ui);
  const hasSuccessfulResult = () =>
    props.tool.result?.settlement === 'returned' && !props.tool.result?.isError;

  const openRef = (ref: { uri: string; title?: string; viewUrl?: string }) => {
    if (!ref.uri) return;
    props.openArtifact({
      uri: ref.uri,
      title: ref.title,
      viewUrl: ref.viewUrl,
      sessionId: props.sessionId,
    });
  };

  if (props.kind === 'artifact') {
    if (props.field === 'arguments') {
      const args = asRecord(props.value);
      const action = asString(args?.action) || 'artifact';
      const hideWhenDone =
        action === 'list' ||
        action === 'read' ||
        action === 'open' ||
        action === 'publish' ||
        action === 'quickstart' ||
        action === 'share' ||
        action === 'adopt';
      if (hasSuccessfulResult() && hideWhenDone) {
        return <If when={false}><View /></If>;
      }
      const rawUrl = asString(args?.url);
      const uri = rawUrl ? toCanonicalUri(rawUrl) : '';
      const title = asString(args?.title) || asString(args?.name) || asString(args?.query);
      const fileCount = Array.isArray(args?.files)
        ? args.files.length
        : asRecord(args?.files)
          ? Object.keys(asRecord(args?.files)!).length
          : 0;
      const details = [
        asString(args?.type),
        asString(args?.scope),
        asString(args?.path),
        fileCount > 0 ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : '',
        asString(args?.intent),
      ]
        .filter(Boolean)
        .join(' · ');
      return (
        <ActionSummaryRow
          ui={ui}
          icon="mosaic"
          action={action}
          primary={title || (rawUrl ? extractId(rawUrl) ?? rawUrl : undefined)}
          detail={details || undefined}
          onOpen={uri ? () => openRef({ uri, title: title || undefined }) : undefined}
        />
      );
    }

    // Artifact result
    const unwrapped = unwrapEnvelope(props.value, props.tool.result?.isError === true);
    if (unwrapped.kind === 'error') {
      return <ErrorNotice ui={ui} message={unwrapped.message} />;
    }
    const res = asRecord(unwrapped.value);
    if (!res) {
      return <CollapsiblePreview ui={ui} content={formatJsonCompact(unwrapped.value)} mono />;
    }

    // 1. Artifact list result
    if (Array.isArray(res.artifacts)) {
      const list = res.artifacts
        .map((item) => parseArtifactRef(item))
        .filter((item): item is ParsedArtifactRef => item !== null);
      const total = typeof res.total === 'number' ? res.total : list.length;
      const visible = list.slice(0, 8);
      return (
        <View style={{ gap: 6, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={[{ fontSize: 11, color: p().muted }, { userSelect: 'none' }]}>
              {total === 0 ? 'No artifacts found' : `${total} ${total === 1 ? 'artifact' : 'artifacts'}`}
            </Text>
          </View>
          <If when={visible.length > 0}>
            <View style={{ gap: 5, minWidth: 0 }}>
              <Each of={visible} key={(item) => item.uri || item.title}>
                {(item) => (
                  <ArtifactHeaderCard
                    ui={ui}
                    title={item().title}
                    subtitle={item().id && item().id !== item().title ? item().id : undefined}
                    badge={item().type || undefined}
                    onOpen={
                      item().uri
                        ? () =>
                            openRef({
                              uri: item().uri,
                              title: item().title,
                              viewUrl: item().viewUrl || undefined,
                            })
                        : undefined
                    }
                  />
                )}
              </Each>
              <If when={total > visible.length}>
                <Text style={[{ fontSize: 11, color: p().muted, paddingLeft: 4 }, { userSelect: 'none' }]}>
                  {`+${total - visible.length} more in Open Artifacts library`}
                </Text>
              </If>
            </View>
          </If>
        </View>
      );
    }

    // 2. Types catalog result
    if (Array.isArray(res.types)) {
      const typeNames = res.types
        .map((item) =>
          typeof item === 'string'
            ? item
            : asString(asRecord(item)?.name) || asString(asRecord(item)?.type) || asString(asRecord(item)?.id),
        )
        .filter(Boolean);
      return (
        <View style={{ gap: 6, minWidth: 0 }}>
          <Text style={[{ fontSize: 11, color: p().muted }, { userSelect: 'none' }]}>
            {`${typeNames.length} available artifact ${typeNames.length === 1 ? 'type' : 'types'}`}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
            <Each of={typeNames.slice(0, 16)} key={(t) => t}>
              {(item) => <Pill ui={ui} label={item()} />}
            </Each>
          </View>
        </View>
      );
    }

    // 3. Single artifact result (publish / open / read / quickstart / share / adopt / call)
    const ref = parseArtifactRef(res);
    const warnings = Array.isArray(res.warnings)
      ? res.warnings.map((w) => (typeof w === 'string' ? w : asString(asRecord(w)?.message))).filter(Boolean)
      : [];
    const nextHint = asString(res.next) || asString(res.message);
    if (ref) {
      const subtitleParts = [
        ref.version ? `v${ref.version}` : '',
        ref.files.length > 0 ? `${ref.files.length} ${ref.files.length === 1 ? 'file' : 'files'}` : '',
        ref.id && ref.id !== ref.title ? ref.id : '',
      ].filter(Boolean);
      return (
        <View style={{ gap: 6, minWidth: 0 }}>
          <ArtifactHeaderCard
            ui={ui}
            title={ref.title}
            subtitle={subtitleParts.join(' · ') || undefined}
            badge={ref.type || undefined}
            statusBadge={ref.status || (res.ok === true ? 'ready' : undefined)}
            statusTone="success"
            onOpen={
              ref.uri
                ? () => openRef({ uri: ref.uri, title: ref.title, viewUrl: ref.viewUrl || undefined })
                : undefined
            }
          />
          <If when={ref.files.length > 0}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
              <Each of={ref.files.slice(0, 8)} key={(f) => f}>
                {(file) => <Pill ui={ui} label={file()} />}
              </Each>
              <If when={ref.files.length > 8}>
                <Pill ui={ui} label={`+${ref.files.length - 8} more`} />
              </If>
            </View>
          </If>
          <If when={warnings.length > 0}>
            <Text style={[{ fontSize: 11, lineHeight: 16, color: p().warn }, { userSelect: 'text' }]}>
              {warnings.slice(0, 3).join(' · ')}
            </Text>
          </If>
          <If when={Boolean(res.result !== undefined && res.result !== null)}>
            <CollapsiblePreview ui={ui} content={formatJsonCompact(res.result)} mono />
          </If>
          <If when={Boolean(nextHint) && res.result === undefined}>
            <Text style={[{ fontSize: 12, lineHeight: 17, color: p().muted }, { userSelect: 'text' }]}>
              {nextHint}
            </Text>
          </If>
        </View>
      );
    }

    return <CollapsiblePreview ui={ui} content={formatJsonCompact(res)} mono />;
  }

  if (props.kind === 'data') {
    if (props.field === 'arguments') {
      const args = asRecord(props.value);
      const action = asString(args?.action) || 'data';
      const isReadOnly = action === 'get' || action === 'list' || action === 'query';
      if (hasSuccessfulResult() && isReadOnly) {
        return <If when={false}><View /></If>;
      }
      const rawUrl = asString(args?.url);
      const uri = rawUrl ? toCanonicalUri(rawUrl) : '';
      const target = [asString(args?.collection), asString(args?.doc_id), asString(args?.path)]
        .filter(Boolean)
        .join('/');
      const writeCount = Array.isArray(args?.writes) ? args.writes.length : 0;
      const detail = [
        writeCount > 0 ? `${writeCount} ${writeCount === 1 ? 'write' : 'writes'}` : '',
        asString(args?.field),
        rawUrl ? extractId(rawUrl) ?? '' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return (
        <ActionSummaryRow
          ui={ui}
          icon="inspector"
          action={action}
          primary={target || undefined}
          detail={detail || undefined}
          onOpen={uri ? () => openRef({ uri }) : undefined}
        />
      );
    }

    // ArtifactData result
    const unwrapped = unwrapEnvelope(props.value, props.tool.result?.isError === true);
    if (unwrapped.kind === 'error') {
      return <ErrorNotice ui={ui} message={unwrapped.message} />;
    }
    const res = asRecord(unwrapped.value);
    if (!res) {
      return <CollapsiblePreview ui={ui} content={formatJsonCompact(unwrapped.value)} mono />;
    }
    const rawUrl = asString(res.url);
    const uri = rawUrl ? toCanonicalUri(rawUrl) : '';
    const collection = asString(res.collection);
    const docId = asString(res.doc_id) || asString(res.id);
    const docs = Array.isArray(res.docs)
      ? res.docs
      : Array.isArray(res.documents)
        ? res.documents
        : Array.isArray(res.items)
          ? res.items
          : null;
    if (docs) {
      const total = typeof res.total === 'number' ? res.total : docs.length;
      return (
        <View style={{ gap: 6, minWidth: 0 }}>
          <ActionSummaryRow
            ui={ui}
            icon="inspector"
            action={collection || 'records'}
            primary={`${total} ${total === 1 ? 'record' : 'records'}`}
            onOpen={uri ? () => openRef({ uri }) : undefined}
          />
          <If when={docs.length > 0}>
            <CollapsiblePreview ui={ui} content={formatJsonCompact(docs.slice(0, 12))} mono />
          </If>
        </View>
      );
    }
    const payload = res.doc ?? res.data ?? res.value;
    const statusLabel =
      res.deleted === true
        ? 'deleted'
        : res.ok === true || res.written !== undefined
          ? 'saved'
          : undefined;
    const target = [collection, docId].filter(Boolean).join('/');
    return (
      <View style={{ gap: 6, minWidth: 0 }}>
        <If when={Boolean(target || statusLabel || uri)}>
          <ActionSummaryRow
            ui={ui}
            icon="inspector"
            action={statusLabel || collection || 'data'}
            primary={target || undefined}
            detail={
              typeof res.count === 'number'
                ? `${res.count} affected`
                : typeof res.written === 'number'
                  ? `${res.written} written`
                  : undefined
            }
            onOpen={uri ? () => openRef({ uri }) : undefined}
          />
        </If>
        <If when={payload !== undefined}>
          <CollapsiblePreview ui={ui} content={formatJsonCompact(payload)} mono />
        </If>
        <If when={payload === undefined && !statusLabel}>
          <CollapsiblePreview ui={ui} content={formatJsonCompact(res)} mono />
        </If>
      </View>
    );
  }

  // props.kind === 'comments'
  if (props.field === 'arguments') {
    const args = asRecord(props.value);
    const action = asString(args?.action) || 'comments';
    if (hasSuccessfulResult() && action === 'read') {
      return <If when={false}><View /></If>;
    }
    const rawUrl = asString(args?.url);
    const uri = rawUrl ? toCanonicalUri(rawUrl) : '';
    const threadId = asString(args?.thread_id);
    const textPreview = asString(args?.text);
    return (
      <ActionSummaryRow
        ui={ui}
        icon="conversation"
        action={action}
        primary={threadId || (rawUrl ? extractId(rawUrl) ?? undefined : undefined)}
        detail={textPreview || undefined}
        onOpen={uri ? () => openRef({ uri }) : undefined}
      />
    );
  }

  // ArtifactComments result
  const unwrapped = unwrapEnvelope(props.value, props.tool.result?.isError === true);
  if (unwrapped.kind === 'error') {
    return <ErrorNotice ui={ui} message={unwrapped.message} />;
  }
  const res = asRecord(unwrapped.value);
  if (!res) {
    return <CollapsiblePreview ui={ui} content={formatJsonCompact(unwrapped.value)} mono />;
  }
  const rawUrl = asString(res.url);
  const uri = rawUrl ? toCanonicalUri(rawUrl) : '';
  const list = Array.isArray(res.threads)
    ? res.threads
    : Array.isArray(res.comments)
      ? res.comments
      : res.thread
        ? [res.thread]
        : res.comment
          ? [res.comment]
          : null;
  if (list) {
    const items = list
      .map((entry, idx) => {
        const obj = asRecord(entry);
        if (!obj) return null;
        const comments = Array.isArray(obj.comments) ? obj.comments : [];
        const latest = comments.length > 0 ? asRecord(comments[comments.length - 1]) : obj;
        const id = asString(obj.id) || asString(obj.thread_id) || `comment-${idx}`;
        const author = asString(latest?.author) || asString(obj.author) || '';
        const body = asString(latest?.text) || asString(latest?.body) || asString(obj.text) || '';
        const resolved = obj.resolved === true || asString(obj.status) === 'resolved';
        return { id, author, body, resolved, count: comments.length || 1 };
      })
      .filter((x): x is { id: string; author: string; body: string; resolved: boolean; count: number } => x !== null);
    return (
      <View style={{ gap: 6, minWidth: 0 }}>
        <ActionSummaryRow
          ui={ui}
          icon="conversation"
          action={`${items.length} ${items.length === 1 ? 'thread' : 'threads'}`}
          onOpen={uri ? () => openRef({ uri }) : undefined}
        />
        <If when={items.length > 0}>
          <View style={{ gap: 5, minWidth: 0 }}>
            <Each of={items.slice(0, 6)} key={(item) => item.id}>
              {(item) => (
                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: p().radius(8),
                    borderWidth: p().lineWidth,
                    borderColor: p().lineSoft,
                    backgroundColor: p().bg,
                    gap: 3,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Pill
                      ui={ui}
                      label={item().resolved ? 'resolved' : 'open'}
                      tone={item().resolved ? 'success' : 'warning'}
                    />
                    <If when={Boolean(item().author)}>
                      <Text style={{ fontSize: 11, fontWeight: '500', color: p().secondary }}>
                        {item().author}
                      </Text>
                    </If>
                    <If when={item().count > 1}>
                      <Text style={{ fontSize: 11, color: p().muted }}>
                        {`${item().count} messages`}
                      </Text>
                    </If>
                  </View>
                  <If when={Boolean(item().body)}>
                    <Text
                      style={[
                        { fontSize: 12, lineHeight: 17, color: p().text, numberOfLines: 3 },
                        { userSelect: 'text' },
                      ]}
                    >
                      {item().body}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    );
  }
  return <CollapsiblePreview ui={ui} content={formatJsonCompact(res)} mono />;
}

# maka-open-artifacts

Standalone [Maka](https://github.com/apache/maka) community plugin for [Open Artifacts](https://github.com/openartifactsai/open-artifacts).

## Capabilities

- **Native Agent tools (`hosts.tools`)**: Bridges Open Artifacts' `Artifact`, `ArtifactData`, and `ArtifactComments` tools to Maka's Agent via `maka.agent.ToolProvider@1` (with `parallel` and multimodal `images` parity), attaching session and workspace context automatically.
- **Bundled workflow skill (`skills/open-artifacts`)**: Ships a Maka-native `SKILL.md` directly inside the `.maka-plugin` package so the Agent automatically knows when and how to build interactive artifacts and handle comment callbacks whenever the plugin is enabled.
- **Least-privilege bidirectional Agent bridge (`hosts.bridge`)**: Imports only the 4 `maka.agent.Agent@1` methods it actually invokes (`models`, `sample`, `sessionCreate`, `sessionSend`) via contract width subtyping, routing Open Artifacts `wake.deliver`, model discovery, session creation, and streaming `agent.sample` without coupling to unrelated Agent methods or additive response fields.
- **Cross-platform Stage viewer (`ui`)**: Contributes the `Open Artifacts` Stage (handling `open-artifacts://` and `open-artifact://` links plus Launchpad search) and custom tool cards, importing only the UI-facing `openartifacts.Daemon@1` method subset. Probes `WebView.available()` at runtime:
  - **macOS Desktop** (and any future Windows/Linux build with NSH `webview` enabled): embeds the Open Artifacts Shell directly in Maka's right-hand Stage with theme sync.
  - **Windows / Linux without WebView & Terminal TUI**: displays the native Stage library and artifact details, falling back cleanly to the system browser via `openUrl`.

## CLI Resolution

By default, `hosts.tools` resolves the Open Artifacts CLI in this order:

1. `cliPath` setting override (executable path, or `.mjs`/`.js`/`.cjs` script launched with `node`).
2. `open-artifacts` on `PATH`.
3. Automatic `npx -y @openartifactsai/cli` fallback (controlled by `useNpxFallback` and `cliPackage`).

## Architecture

Single immutable `.maka-plugin` package with an acyclic multi-Host + UI DAG and narrowed contract edges:

```text
ui ──(6 daemon methods)──▶ hosts.tools (exports ToolProvider@1, full openartifacts.Daemon@1)
                                ▲
agent ──────────────────────────┤
  ▲                             │ (4 daemon methods)
  └─(4 Agent@1 methods)─ hosts.bridge (exports openartifacts.Bridge@1)
```

## Build & Test

```bash
# Run pure-core protocol and contract tests
npm test

# Build dist/plugin.maka-plugin and root maka.extension.json
MAKA_BIN=/path/to/maka npm run build

# Run live end-to-end tests against an isolated temporary Maka State Root
MAKA_BIN=/path/to/maka npm run test:e2e
```

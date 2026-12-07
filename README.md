# maka-open-artifacts

Standalone [Maka](https://github.com/apache/maka) community plugin for [Open Artifacts](https://github.com/openartifactsai/open-artifacts).

## Capabilities

- **Native Agent tools (`hosts.tools`)**: Bridges Open Artifacts' `Artifact`, `ArtifactData`, and `ArtifactComments` tools to Maka's Agent via `maka.agent.ToolProvider@1`, attaching session and workspace context automatically.
- **Bidirectional Agent bridge (`hosts.bridge`)**: Routes Open Artifacts `wake.deliver` (comments, edit requests, task completions) into Maka sessions, exposes Maka's model catalog (`session.models`), starts new sessions from the Shell (`session.start`), and streams artifact `sample.create` / `sample.cancel` calls through Maka's `agent.sample`.
- **Cross-platform Stage viewer (`ui`)**: Contributes the `Open Artifacts` Stage (handling `open-artifacts://` and `open-artifact://` links plus Launchpad search). Probes `WebView.available()` at runtime:
  - **macOS Desktop** (and any future Windows/Linux build with NSH `webview` enabled): embeds the Open Artifacts Shell directly in Maka's right-hand Stage with theme sync.
  - **Windows / Linux without WebView & Terminal TUI**: displays the native Stage library and artifact details, falling back cleanly to the system browser via `openUrl`.

## CLI Resolution

By default, `hosts.tools` resolves the Open Artifacts CLI in this order:

1. `cliPath` setting override (executable path, or `.mjs`/`.js`/`.cjs` script launched with `node`).
2. `open-artifacts` on `PATH`.
3. Automatic `npx -y @openartifactsai/cli` fallback (controlled by `useNpxFallback` and `cliPackage`).

## Architecture

Single immutable `.maka-plugin` package with an acyclic multi-Host + UI DAG:

```text
ui ──────────▶ hosts.tools (exports ToolProvider@1, openartifacts.Daemon@1; zero imports)
                    ▲
agent ──────────────┤
  ▲                 │
  └── hosts.bridge ─┘ (imports Agent@1 + Daemon@1; exports openartifacts.Bridge@1)
```

## Build & Test

```bash
# Run pure-core protocol tests
npm test

# Build dist/plugin.maka-plugin and root maka.extension.json
MAKA_BIN=/path/to/maka npm run build

# Run live end-to-end tests against an isolated temporary Maka State Root
MAKA_BIN=/path/to/maka npm run test:e2e
```

# XO Language Server

An editor-independent [Language Server Protocol](https://microsoft.github.io/language-server-protocol/)
server for [XO](https://github.com/xojs/xo). It provides live diagnostics, quick
fixes, suggestions, fix-all code actions, and document/range formatting using
the XO version installed in your project.

Extracted from [vscode-linter-xo](https://github.com/xojs/vscode-linter-xo).
This package is pure ESM and does not require VS Code or its extension host.

## Requirements

- Node.js **24 or newer**, also satisfying your project's XO runtime requirements.
- XO declared in the project's `dependencies` or `devDependencies`, with the
  project dependencies installed.
- An editor/LSP client that can start a server over stdio, Node IPC, TCP, or a named pipe/Unix socket.

XO is intentionally not a runtime dependency of the server: each project keeps
its own XO version, rules, plugins, and configuration. Only use the server in
trusted projects, since XO and its configuration execute JavaScript.

## Build and run this checkout

```sh
npm ci
npm run build
node dist/src/cli.js --stdio
```

The server waits for framed LSP messages; it does not accept source text as stdin
like the XO command does. Configure your editor with this command and arguments:

```text
command: node
arguments: /absolute/path/to/xo-language-server/dist/src/cli.js --stdio
```

For source development, Node's native TypeScript support can run the same CLI:

```sh
node src/cli.ts --stdio
```

## CLI and package installation

The npm package exposes the `xo-language-server` executable. To test local
installation before a release is published:

```sh
npm pack
# In another directory, install the tarball printed by npm pack:
npm install /absolute/path/to/xo-language-server/xo-language-server-0.0.0.tgz
npx --no-install xo-language-server --help
```

After installation, an editor can run:

```sh
xo-language-server --stdio
```

A transport flag is required. The CLI validates arguments and delegates transport
selection to `vscode-languageserver` without rewriting them:

| Flag | Transport |
| --- | --- |
| `--stdio` | stdin/stdout |
| `--node-ipc` | Existing Node IPC channel (for example, via `child_process.fork`) |
| `--socket <port>` | Connect to the client's TCP listener on `127.0.0.1` |
| `--pipe <path>` | Connect to the client's named pipe or Unix-domain socket |

Choose exactly one transport. `--socket`, `--pipe`, and `--clientProcessId` also
accept `--option=value`. For pipe paths containing `=`, use the spaced form.
`--clientProcessId <pid>` enables the library's watchdog, which exits when the
client disappears. Socket ports must be integers from 1 to 65535, and client
process IDs must be positive integers up to 2147483647.

`--help` and `--version` print metadata and exit without loading the server.
Unknown flags and invalid arguments fail on stderr. During a stdio session,
stdout contains only protocol messages; the library redirects console logging
to LSP log messages.
The `prepack` hook builds the ESM JavaScript and declarations before packaging.

## Editor configuration

The server requests the **`xo` configuration section** when the client advertises
`workspace.configuration`. Clients should return the contents of that section
for the requested `scopeUri`.

For example, a client settings object can contain:

```json
{
  "xo": {
    "enable": true,
    "format": { "enable": true },
    "options": {},
    "overrideSeverity": "off",
    "debounce": 0,
    "validate": null
  }
}
```

Clients without `workspace.configuration` supply the XO section directly through
`initializationOptions`:

```json
{"initializationOptions": {"enable": true, "format": {"enable": true}}}
```

After initialization, these clients can replace their settings through
`workspace/didChangeConfiguration` using a namespaced `xo` section:

```json
{"settings": {"xo": {"enable": false}}}
```

Each supplied `settings.xo` replaces the previous XO settings; it is not a partial
merge. Omitted options return to their defaults, including formatting being disabled.
An empty or null XO section resets all options to defaults. A notification without
an `xo` section retains the current settings. Malformed XO sections (such as a
boolean, string, or array) are logged and leave the previous settings unchanged.
Changes invalidate cached diagnostics and edits and relint open documents.

The server does not send configuration requests to clients that do not support
them. Clients advertising `workspace.configuration` continue to supply
resource-scoped settings through configuration requests; notification payloads do
not override those settings.

| Setting | Default | Purpose |
| --- | --- | --- |
| `xo.enable` | `true` | Enable linting and code actions. |
| `xo.format.enable` | `false` | Enable standard document/range formatting with XO fixes. |
| `xo.options` | `{}` | Options passed to XO's `lintText`. The server supplies document path and working directory. |
| `xo.overrideSeverity` | `"off"` | Preserve severity, or override it with `"info"`, `"warn"`, or `"error"`. |
| `xo.debounce` | `0` | Delay in milliseconds used by the inherited lint queue. |
| `xo.path` | unset | Custom XO module entry path, absolute, project-relative, or a `file:` URI. |
| `xo.validate` | `null` | Automatic supported-language selection, or an explicit array of LSP language IDs. |

Projects still need a package declaring XO, even when `xo.path` selects a custom
module entry. Workspace discovery walks parent directories to find that package.
Formatting is opt-in so attaching the server does not silently replace another
formatter. The editor must separately choose this server as its formatter and
enable its own format-on-save setting.

XO receives absolute `cwd` and `filePath` options; the server does not change its
process working directory. Custom configurations and plugins should resolve
filesystem paths relative to their configuration file or use explicit paths,
rather than assuming `process.cwd()` is the project directory.

### Supported documents

Automatic defaults lint JavaScript/JSX and TypeScript/TSX. With XO 5 or newer they
also enable Vue, Svelte, Astro, HTML, Markdown, JSON, JSONC, JSON5, and CSS. Explicit
`xo.validate` arrays override these defaults; actual lint support still depends
on the project's XO version/configuration. Clients must send the corresponding
LSP IDs, such as `javascriptreact` for JSX and `typescriptreact` for TSX.

### Protocol features

- Incremental document synchronization and push diagnostics for open buffers.
- Quick fixes, suggestions, and ESLint rule-disable actions.
- `source.fixAll` and `source.fixAll.xo` actions, including requests without diagnostics.
- Standard document/range formatting when `xo.format.enable` is true.
- Standard `shutdown`/`exit` lifecycle.
- The inherited optional `textDocument/xo/allFixes` request returns
  `{documentVersion, edits}`. New clients can use standard code actions instead.

## Request, notification, and cache flowcharts

Open [the protocol and cache atlas](docs/request-notification-flows.html) directly
in a browser for detailed, offline flowcharts of every application request and
notification, shared function paths, cache hits and invalidation, queue timing,
and stale-result guards. The guide also documents relevant library-managed
messages and current implementation caveats, with links to source files.

## Development

```sh
npm run check
npm run lint
npm test
npm run test:coverage
```

The tsconfigs remain those supplied by the starter template. Source and tests
use `.ts` imports and erasable TypeScript syntax; the build rewrites local imports
to `.js`. No bundler, CommonJS build, or TypeScript execution loader is needed.
Importing the package's `XoLanguageServer` export does not start it automatically;
process startup is confined to the CLI. Constructing `new XoLanguageServer()`
uses the underlying library's command-line transport selection, so callers must
provide `--stdio`, `--node-ipc`, `--socket`, or `--pipe` in `process.argv`. The
underlying library also checks `--clientProcessId` at import time.

The test suite includes the original server tests plus subprocess integration
coverage of the compiled CLI across all supported transports. See [test/tests.md](test/tests.md).

## Error reporting and optional editor status

Background lint failures clear stale diagnostics and fixes and are logged through
`window/logMessage` with error severity, including the stack and available causes.
They do not trigger error popups. Formatting and code-action requests still return
errors when they fail. Every failure is logged; identical status updates are suppressed.

The server sends `xo/status` notifications whenever the error status changes.
No capability negotiation or initialization option is needed. Clients can handle
these notifications to display a persistent error indicator:

```json
{"scopeUri": "file:///workspace/project", "state": "error", "message": "Unable to load XO configuration"}
```

After XO successfully runs again in that scope:

```json
{"scopeUri": "file:///workspace/project", "state": "ready"}
```

The scope is the discovered XO package-root URI, falling back to the document URI
when discovery has not succeeded. This reports the last observed operational
failure, not an aggregate health check: a successful XO run clears the project's
previous error. Skipped or disabled linting does not clear it. Ordinary lint
violations are diagnostics, not status errors. No initial ready notification is
sent, and clients must discard old status when the server restarts or disconnects.
Clients without a status handler still receive standard logs, diagnostics, and
request errors; they do not display a custom status indicator.
The package exports `xoStatusNotification` and `XoStatusParameters` for client use.

This protocol does not change configuration caching or add automatic recovery;
configuration changes may still require a server restart as described below.

## Current limitations

This is an initial standalone extraction, not a replacement rollout for the
existing VS Code extension. No editor clients have been switched to this package.

- Restart the language-server process after changing XO config files or project
  dependencies. The VS Code client's file watchers were not copied, and Node/XO
  may cache ESM configuration within a process.
- Diagnostics cover open buffers, not a full-project lint command.
- Existing lint/fix queue behavior is preserved; runtime and cross-editor
  compatibility beyond the integration tests still needs broader verification.

## License

MIT. The original server's Sam Verschueren copyright notice is preserved alongside
this project's existing notice in [LICENSE](LICENSE).

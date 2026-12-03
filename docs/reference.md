# XO Language Server reference

For installation and editor setup, see the [README](../README.md).

## CLI

Run `xo-language-server --help` for usage or `xo-language-server --version` for
the installed version.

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
configuration changes may still require a server restart. See
[troubleshooting](../README.md#troubleshooting).

## Embedding the server

The package is pure ESM. Importing `XoLanguageServer` does not start it;
process startup is confined to the CLI. Constructing `new XoLanguageServer()`
uses the underlying library's command-line transport selection, so callers must
provide `--stdio`, `--node-ipc`, `--socket`, or `--pipe` in `process.argv`.
The library also checks `--clientProcessId` at import time.

## Request and cache flowcharts

Open the [protocol and cache atlas](request-notification-flows.html) in a browser
for offline flowcharts of requests, notifications, caches, queue timing, and
stale-result guards, with links to source files.

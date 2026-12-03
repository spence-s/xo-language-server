# XO Language Server

Live diagnostics, quick fixes, fix-all code actions, and optional formatting
using **your project's [XO](https://github.com/xojs/xo) version and configuration**.
Works with editors that support the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/).
Extracted from [vscode-linter-xo](https://github.com/xojs/vscode-linter-xo);
no VS Code installation is required.

## Requirements

- **Node.js 24+**, available to your editor and compatible with your project's XO.
- **XO declared in your project's `dependencies` or `devDependencies`**, with
  dependencies installed. To add it: `npm install --save-dev xo`.

Only open trusted projects: XO and its configuration execute JavaScript.
The server does not bundle XO, so each project controls its own version and rules.

## Install

Install the [npm package](https://www.npmjs.com/package/xo-language-server):

```sh
npm install --global xo-language-server
```

Configure your editor to run `xo-language-server --stdio`, or run without a
global installation using:

```sh
npx --yes xo-language-server@latest --stdio
```

The server waits for LSP messages from an editor; it is not a stdin-based linter.
Use `xo-language-server --help` to check installation and CLI options.

To update a global installation, run `npm install --global xo-language-server@latest`
and restart the server. The `npx` command requests the latest release at startup
and needs registry access to check for updates and download uncached packages.

## Zed

Follow the **[Zed setup guide](editors/zed/README.md)**. Install the npm server,
then install the local Zed adapter. The adapter is not yet in Zed's extension
registry and does not download or update the server automatically.

## Neovim

Follow the **[Neovim setup guide](editors/nvim/README.md)** for Neovim 0.11+.
It uses the built-in LSP client; no LSP plugin is required. Both global npm
installation and `npx` are supported.

## Other editors

Use this stdio command in your LSP client:

```text
command: xo-language-server
arguments: --stdio
```

Settings belong in the **`xo` section**. Formatting is disabled by default;
set `xo.format.enable` to `true` and select XO as your editor's formatter to
use it. Quick fixes and fix-all actions do not require formatting to be enabled.
See the [settings and protocol reference](docs/reference.md#editor-configuration)
for all options, other transports, and client integration details.

JavaScript/JSX and TypeScript/TSX are supported by default. XO 5+ also enables
Vue, Svelte, Astro, HTML, Markdown, JSON/JSONC/JSON5, and CSS, subject to the
project's XO configuration and the editor's language support.

## Troubleshooting

- **Server won't start:** check that your editor can find Node.js 24+ and
  `xo-language-server` (or `npx`) on its PATH. Use an absolute executable path
  in the editor configuration if needed.
- **No diagnostics:** the document must belong to a package declaring XO, with
  dependencies installed. Documents outside XO projects are skipped.
- **Duplicate diagnostics:** disable the editor's ESLint server for that project.
  Keep primary language servers for navigation and completion.
- **Config or dependencies changed:** restart the server, including after adding
  XO to a previously non-XO project. Configuration and module discovery are cached;
  automatic file watching/reloading is not implemented.

Diagnostics cover open buffers, not the whole project. Background lint failures
are logged without popups; see your editor's LSP logs. Clients may also handle
[optional `xo/status` notifications](docs/reference.md#error-reporting-and-optional-editor-status).

## Development

Building from source is only needed when working on the server:

```sh
npm ci
npm run build
node dist/src/cli.js --stdio
```

For development without a build, run `node src/cli.ts --stdio` or `npm run dev`.
The package uses pure ESM, `.ts` imports, and Node's native type stripping;
the build emits JavaScript and declarations. `npm pack` builds the npm tarball
through the `prepack` hook.

```sh
npm run build && npm run check && npm run lint && npm test
```

See the [test guide](test/tests.md), [server reference](docs/reference.md), and
[protocol and cache atlas](docs/request-notification-flows.html) for details.
Use `npm run test:coverage` for coverage.

## License

MIT. The original server's Sam Verschueren copyright notice is preserved in
[LICENSE](LICENSE).

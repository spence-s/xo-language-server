# XO for Zed

Adds XO diagnostics and code actions alongside Zed's existing language servers,
with optional formatting. See the [main README](../../README.md) for requirements
and supported languages.

## Setup

1. Install **Node.js 24+** and your project's dependencies, including XO.
   Only open trusted projects: XO and its configuration execute JavaScript.
2. Install the server from npm:

   ```sh
   npm install --global xo-language-server
   ```

3. Clone this repository to get the Zed adapter (no server build is needed):

   ```sh
   git clone https://github.com/spence-s/xo-language-server.git
   ```

4. Install Rust through [rustup](https://rustup.rs/). In Zed's command palette,
   run **zed: install dev extension** and select the checkout's `editors/zed`
   directory. Zed compiles the adapter and installs the required WebAssembly target.
5. Open a file in an XO project. With the default language-server settings,
   XO attaches automatically and runs `xo-language-server --stdio` from PATH.

The **server is published on npm**, but the **Zed adapter is not yet published
in Zed's extension registry**. The adapter does not download or update the server.
To update the server, run `npm install --global xo-language-server@latest` and
restart it in Zed.

### Use npx instead of a global installation

Skip step 2 and add this to Zed's settings:

```json
{
  "lsp": {
    "xo": {
      "binary": {
        "path": "npx",
        "arguments": ["--yes", "xo-language-server@latest", "--stdio"]
      }
    }
  }
}
```

This checks npm for the latest release at startup and downloads it when needed.
If Zed cannot find the command, replace `"npx"` with the absolute path from
`command -v npx` (`where npx` on Windows). Node.js 24+ must also be on Zed's PATH.
For a global installation, you can similarly set `binary.path` to the absolute
path of `xo-language-server` and omit `binary.arguments` (it defaults to `--stdio`).

## Attachment and disabling XO

- Default server lists containing `"..."` include XO. If you use an explicit
  list without `"..."`, add `"xo"` to it. Keep your primary language server for
  navigation and completion; disable ESLint if it duplicates XO diagnostics.
- Files outside packages declaring XO are skipped. Missing dependencies or
  broken configuration in an XO project are reported as errors.
- Zed must recognize the language. Install language extensions for Vue, Svelte,
  Astro, or JSON5 as needed. Some Zed versions identify JSONC as **JSON**;
  both names are registered, and XO uses the file extension to select its parser.

To prevent XO from starting, add this to Zed's settings:

```json
{
  "language_servers": ["!xo", "..."]
}
```

Use the same list under `languages.JavaScript.language_servers` to disable it
only for JavaScript (or choose another language). Language-specific lists replace
the global list, so they need their own exclusion. Setting
`lsp.xo.settings.xo.enable` to `false` disables linting, not the server process.

## Formatting (optional)

Merge this into Zed's settings to enable XO formatting for JavaScript:

```json
{
  "lsp": {
    "xo": {
      "settings": {
        "xo": {
          "format": { "enable": true }
        }
      }
    }
  },
  "languages": {
    "JavaScript": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    }
  }
}
```

Repeat the language entry for the languages you want, such as `TypeScript` and
`TSX`. All server settings go under **`lsp.xo.settings.xo`**; see the
[settings reference](../../docs/reference.md#editor-configuration).

Alternatively, to apply XO fixes on save alongside another formatter, use:

```json
{
  "format_on_save": "on",
  "code_actions_on_format": { "source.fixAll.xo": true }
}
```

Fix-all actions do not require `xo.format.enable`. Language-specific settings
can override these global values. The adapter does not enable edits on save
by default.

## Troubleshooting

Use **zed: open log** for startup and lint errors. Check that Zed can find
Node.js 24+ and the configured executable. Restart the server after changing
XO configuration or dependencies, or after adding XO to a project.

## Adapter development

From the repository root:

```sh
cargo fmt --manifest-path editors/zed/Cargo.toml -- --check
cargo check --manifest-path editors/zed/Cargo.toml --locked
cargo build --manifest-path editors/zed/Cargo.toml --locked --target wasm32-wasip2
```

Install the target with `rustup target add wasm32-wasip2` if needed. After changing
the adapter, verify attachment, diagnostics, quick fixes, fix-all, and opt-in
formatting in an XO project; also check that non-XO projects are skipped and
`"!xo"` prevents attachment.

New languages need manifest entries and LSP language-ID mappings; there is no
wildcard registration. See Zed's [extension development guide](https://zed.dev/docs/extensions/developing-extensions).
Registry publication requires a separate repository with this directory's
contents at its root and a license copy; see the
[publishing prerequisites](https://zed.dev/docs/extensions/publishing/prerequisites).

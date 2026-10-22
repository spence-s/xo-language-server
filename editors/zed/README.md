# XO for Zed

A small adapter for [XO Language Server](../../README.md). It adds diagnostics,
quick fixes, fix-all code actions, and optional formatting to Zed's existing
JavaScript (including JSX), TypeScript/TSX, Vue, Svelte, Astro, HTML, Markdown,
JSON/JSONC/JSON5, and CSS support. It does not replace primary language servers
or install grammars. Additional formats require **XO 5+** and support in your
project’s XO configuration.

## Install locally

1. Install Node.js **24+** and your project's dependencies, including XO. XO
   attaches by default after installation, so only open trusted XO projects:
   their XO dependency and configuration execute JavaScript.
2. Build the language server from the repository root:

   ```sh
   npm ci
   npm run build
   ```

3. Install Rust through [rustup](https://rustup.rs/), then run **zed: install dev
   extension** from Zed's command palette and select this `editors/zed` directory.
   Zed compiles the Rust adapter to WebAssembly and installs the required target.
4. Add the following to Zed's settings, replacing the absolute paths:

   ```json
   {
     "lsp": {
       "xo": {
         "binary": {
           "path": "/absolute/path/to/node",
           "arguments": [
             "/absolute/path/to/xo-language-server/dist/src/cli.js",
             "--stdio"
           ]
         }
       }
     }
   }
   ```

   Find your Node path with `command -v node` (`where node` on Windows). Instead
   of the checkout command, you can install the server tarball globally with
   `npm install --global /absolute/path/to/xo-language-server-0.0.0.tgz` after
   running `npm pack`. If `xo-language-server` and Node 24+ are on Zed's PATH,
   omit the `binary` object; the extension runs `xo-language-server --stdio`.
   It never automatically downloads npm packages.

## Default attachment and disabling XO

XO attaches by default for its registered languages when Zed's language-server
list includes `"..."`. No per-language settings are required, and existing
language servers, including TypeScript's navigation/completion, remain available.
If you have an explicit list without `"..."`, add `"xo"` to that list to enable it.
Disable an existing ESLint server if it reports the same diagnostics.

The process can start even in a non-XO project, but documents outside any package
declaring XO are skipped quietly without importing XO. A project that declares
XO but has missing dependencies or a broken config still reports errors; those
are setup problems, not non-XO projects. Restart the server after adding XO to a
previously non-XO project because workspace discovery is cached.

To prevent XO from starting globally:

```json
{
  "language_servers": ["!xo", "..."]
}
```

Or disable it for a particular language:

```json
{
  "languages": {
    "JavaScript": { "language_servers": ["!xo", "..."] }
  }
}
```

Language-specific server lists replace the global list, so they may need their
own `"!xo"` exclusion. You can also disable or uninstall the extension. Setting
`lsp.xo.settings.xo.enable` to `false` disables linting and code actions but does
not prevent the server process from starting.

Zed must recognize the document's language before it can attach XO. Install the
corresponding Zed language extension for formats such as Vue, Svelte, Astro, or
JSON5 when needed. Some Zed versions classify JSONC documents as **JSON** rather
than a separate **JSONC** language; both registrations are included. Check the
language name in Zed's status bar if a file does not attach. XO still receives
the file path and uses its extension to choose the appropriate parser.

The manifest includes every default language supported by this server. There is
no Zed wildcard registration for arbitrary languages: a new language supported
by a future XO release also needs a manifest entry and LSP language-ID mapping
here, and may need `xo.validate` if it is not yet in the server's defaults.

## Settings and formatting

Server settings go under **`lsp.xo.settings.xo`**, not directly under `lsp.xo`.
For example, merge this into your settings to enable formatting and select XO
as the formatter:

```json
{
  "lsp": {
    "xo": {
      "settings": {
        "xo": {
          "enable": true,
          "format": { "enable": true }
        }
      }
    }
  },
  "languages": {
    "JavaScript": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "TypeScript": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "TSX": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "Vue.js": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "Svelte": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "Astro": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "HTML": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "Markdown": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "JSON": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "JSONC": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "JSON5": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    },
    "CSS": {
      "formatter": { "language_server": { "name": "xo" } },
      "format_on_save": "on"
    }
  }
}
```

Without this opt-in, formatting stays disabled in the server. Quick fixes and
fix-all actions do not require formatting to be enabled. See the root README's
[settings reference](../../README.md#editor-configuration) for other options.
Restart the server after changing XO config or dependencies.

For optional XO fixes on save without choosing XO as the formatter for every
language, set these top-level Zed preferences:

```json
{
  "format_on_save": "on",
  "code_actions_on_format": { "source.fixAll.xo": true }
}
```

This uses fix-all actions and does not require `xo.format.enable`. It can run
alongside another formatter. Language-specific preferences may override these
global values. The extension does not enable edits on save automatically.

## Development and verification

```sh
cargo fmt --manifest-path editors/zed/Cargo.toml -- --check
cargo check --manifest-path editors/zed/Cargo.toml --locked
cargo build --manifest-path editors/zed/Cargo.toml --locked --target wasm32-wasip2
```

Run these from the repository root. For the last command, install the target
with `rustup target add wasm32-wasip2` if Zed has not already installed it.

After installing the dev extension, open a trusted XO project and check:

- XO attaches without explicit per-language enablement; a `"!xo"` exclusion
  prevents attachment, and other language servers remain available.
- Opening a project that does not declare XO produces no missing-XO messages.
- A project declaring XO with missing dependencies still reports setup errors.
- A lint error appears in an open JS/TS/TSX buffer, and with XO 5+ in JSON,
  Markdown, CSS, and the other enabled formats supported by the project.
- JSONC/JSON5 documents attach under the language Zed assigns and are parsed by
  XO using their actual file extensions.
- A quick fix and a source fix-all action apply edits.
- Formatting only runs after enabling it and selecting XO as above.
- An explicit `binary` command works, and removing it works when the executable
  is on PATH.

Use **zed: open log** to investigate startup errors. See Zed's
[extension development guide](https://zed.dev/docs/extensions/developing-extensions)
for rebuilding and debugging. This directory is a local dev extension, not a
published registry entry. Registry submission requires a separate extension
repository with this directory's contents at its root and its own license copy;
follow Zed's [publishing prerequisites](https://zed.dev/docs/extensions/publishing/prerequisites).

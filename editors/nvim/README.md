# XO for Neovim

Use **Neovim 0.11+** with its built-in LSP client. No `nvim-lspconfig` or other
plugin is required. See the [main README](../../README.md) for server requirements.

## Setup

1. Install **Node.js 24+** and your project's dependencies, including XO.
   Only open trusted projects: XO and its configuration execute JavaScript.
2. Install the server:

   ```sh
   npm install --global xo-language-server
   ```

3. Add this to your `init.lua`:

   ```lua
   vim.lsp.config('xo', {
     cmd = { 'xo-language-server', '--stdio' },
     filetypes = {
       'javascript', 'javascriptreact', 'typescript', 'typescriptreact',
       'vue', 'svelte', 'astro', 'html', 'markdown',
       'json', 'jsonc', 'json5', 'css',
     },
     root_markers = { 'package.json', '.git' },
   })
   vim.lsp.enable('xo')
   ```

4. Restart Neovim and open a file in an XO project. Diagnostics appear
   automatically. Use `:checkhealth vim.lsp` to confirm that XO is attached.

JavaScript/JSX and TypeScript/TSX work by default. The other listed formats
require XO 5+ and support in your project's configuration. Neovim must assign a
matching filetype (`:set filetype?`); some formats need a filetype plugin.
Documents outside packages declaring XO are skipped.

Keep your primary language server for completion and navigation. Disable any
ESLint client that reports duplicate diagnostics.

### Use npx instead of a global installation

Skip step 2 and replace `cmd` with:

```lua
cmd = { 'npx', '--yes', 'xo-language-server@latest', '--stdio' },
```

This checks npm for the latest release at startup and downloads it when needed.
For a global installation, update with
`npm install --global xo-language-server@latest`, then restart the server.

## Code actions

Use Neovim's default **`gra`** mapping or run:

```vim
:lua vim.lsp.buf.code_action()
```

Choose a quick fix or XO's fix-all action. Formatting does not need to be enabled
for code actions.

## Formatting (optional)

Add this field inside the `vim.lsp.config('xo', { ... })` table above:

```lua
settings = {
  xo = {
    format = { enable = true },
  },
},
```

Restart the server, then format the current buffer with XO:

```vim
:lua vim.lsp.buf.format({ name = 'xo' })
```

The `name` filter avoids running other attached formatters. Formatting does not
run on save automatically. See the [settings reference](../../docs/reference.md#editor-configuration)
for other options, and Neovim's [`:help lsp`](https://neovim.io/doc/user/lsp/)
for format-on-save configuration.

## Troubleshooting

- **Won't start:** Neovim must be able to find Node.js 24+ and
  `xo-language-server` (or `npx`). Use an absolute executable path in `cmd` if needed.
- **Not attached:** check `:checkhealth vim.lsp`, the buffer's filetype, and
  that the project has a `package.json`.
- **Lint errors or missing diagnostics:** check that the project declares XO
  and its dependencies are installed. Open the LSP log with
  `:lua vim.cmd('tabnew ' .. vim.lsp.log.get_filename())`.
- **Changed XO config or dependencies:** restart Neovim to clear the server's
  caches. This is also needed after adding XO to a previously non-XO project.

use zed::settings::LspSettings;
use zed::{Command, LanguageServerId, Result, Worktree, serde_json::Value};
use zed_extension_api as zed;

struct XoExtension;

impl zed::Extension for XoExtension {
    /// Creates the stateless adapter. Server installation and XO versions remain
    /// under user control, so there is no download cache or runtime state to keep.
    fn new() -> Self {
        Self
    }

    /// Starts the installed stdio server, allowing an explicit command and args
    /// for checkouts or custom Node installations. Worktree lookup uses the host
    /// PATH rather than the WebAssembly extension's isolated environment.
    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Command> {
        let settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree)?;
        let binary = settings.binary;
        let command = binary
            .as_ref()
            .and_then(|binary| binary.path.clone())
            .or_else(|| worktree.which("xo-language-server"))
            .ok_or(
                "Install xo-language-server on PATH or set lsp.xo.binary.path in Zed settings.",
            )?;
        let args = binary
            .and_then(|binary| binary.arguments)
            .unwrap_or_else(|| vec!["--stdio".into()]);

        Ok(Command {
            command,
            args,
            env: Default::default(),
        })
    }

    /// Returns the whole settings object so workspace/configuration can resolve
    /// the server's `xo` section. Keeping that nesting matches other LSP clients
    /// and leaves formatting opt-in through the server's existing defaults.
    fn language_server_workspace_configuration(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<Value>> {
        Ok(LspSettings::for_worktree(language_server_id.as_ref(), worktree)?.settings)
    }
}

zed::register_extension!(XoExtension);

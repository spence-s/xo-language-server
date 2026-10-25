# XO language server testing

The server-side tests were copied from `vscode-linter-xo` and adapted to this
package's ESM source layout and strict TypeScript configuration. The one excluded
suite, `language-validation.test.ts`, tests the VS Code client's status-bar
selection and depends on VS Code types; it is not language-server behavior.
The equivalent server-side XO-version/language routing coverage is retained in
`get-lint-results.test.ts`.

## Execution

Tests use Node 24+'s native TypeScript type stripping and built-in test runner.
Enums and constructor parameter properties were replaced with erasable syntax;
no `tsx` loader or experimental transform-types flag is needed. Glob patterns
are quoted so Node discovers both top-level and nested tests on every shell.
Type checking is a separate `npm run check` step.

`npm test` builds first, allowing subprocess tests to execute the exact compiled
CLI shipped in the package. Coverage and watch commands also build first through
their npm lifecycle hooks, so CI does not depend on a pre-existing `dist/`.

## Coverage

- Original diagnostic construction and quick-fix/rule-disable behavior.
- Original LSP initialization, synchronization, and code-action suites.
- XO 4/5 automatic validation boundaries and explicit language overrides.
- Real XO linting, cached edits, formatting, and clearing diagnostics.
- CLI help/version/error handling without opening an LSP listener.
- Real stdio sessions with and without `workspace.configuration` support.
- IPC, TCP, and pipe sessions, including spaced and inline transport values.
- CLI argument validation and client-process watchdog delegation.
- Socket/pipe sessions are skipped only when the environment denies listener creation.
- Default enable behavior without an editor extension manifest.
- Source fix-all requests with no client-provided diagnostics.
- Disabling the server through settings changes and clearing stale diagnostics.
- Formatting requests after document close and orderly shutdown/exit.
- Nonzero exit when the client omits shutdown.

Temporary XO workspaces are created inside the checkout so installed XO and its
transitive dependencies are available. Test cleanup removes them on completion.
The inherited ESM-config-cache test intentionally documents a current limitation:
a server process restart is still needed to reliably reload JavaScript XO config.

## Error status integration

`integration/status.test.ts` exercises a real invalid XO configuration, error-level
logging without popups, project status without capability negotiation, repeated-error suppression,
skipped linting, successful retry and recurrence, and request settlement for
non-Error throws. Recovery uses a controlled XO implementation because failed
ESM imports cannot reliably be reloaded in the same process.

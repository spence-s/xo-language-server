import {
  CodeAction,
  Diagnostic,
  Range,
  Position,
  DiagnosticSeverity,
  CodeActionKind,
  uinteger,
  type CodeActionParams,
} from 'vscode-languageserver';

/**
 * Creates the getTextDocument fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getTextDocument = () => ({uri: 'uri'});
/**
 * Creates the getZeroPosition fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getZeroPosition = () => Position.create(0, 0);
/**
 * Creates the getZeroRange fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getZeroRange = () => Range.create(getZeroPosition(), getZeroPosition());
/**
 * Creates the getXoDiagnostic fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getXoDiagnostic = () =>
  Diagnostic.create(getZeroRange(), 'test message', DiagnosticSeverity.Error, 'test', 'XO');
/**
 * Creates the getCodeActionParameters fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getCodeActionParameters = (): CodeActionParams => ({
  textDocument: getTextDocument(),
  range: getZeroRange(),
  context: {diagnostics: [getXoDiagnostic()]},
});

/**
 * Creates the getIgnoreSameLineCodeAction fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getIgnoreSameLineCodeAction = () => ({
  ...CodeAction.create(
    'Ignore Rule test: Same Line',
    {
      changes: {
        uri: [
          {
            range: Range.create(
              Position.create(0, uinteger.MAX_VALUE),
              Position.create(0, uinteger.MAX_VALUE),
            ),
            newText: ' // eslint-disable-line test',
          },
        ],
      },
    },
    CodeActionKind.QuickFix,
  ),
  diagnostics: [getXoDiagnostic()],
});

/**
 * Creates the getIgnoreNextLineCodeAction fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getIgnoreNextLineCodeAction = () => ({
  ...CodeAction.create(
    'Ignore Rule test: Line Above',
    {
      changes: {
        uri: [
          {
            range: getZeroRange(),
            newText: '// eslint-disable-next-line test\n',
          },
        ],
      },
    },
    CodeActionKind.QuickFix,
  ),
  diagnostics: [getXoDiagnostic()],
});

/**
 * Creates the getIgnoreFileCodeAction fixture consumed by the copied LSP tests.
 * Stable URI, range, and rule values make complete action comparisons meaningful.
 */
export const getIgnoreFileCodeAction = () => ({
  ...CodeAction.create(
    'Ignore Rule test: Entire File',
    {
      changes: {
        uri: [
          {
            range: getZeroRange(),
            newText: '/* eslint-disable test */\n',
          },
        ],
      },
    },
    CodeActionKind.QuickFix,
  ),
  diagnostics: [getXoDiagnostic()],
});

import {
  TextEdit,
  uinteger,
  Range,
  Position,
  CodeActionKind,
  type Diagnostic,
  type CodeAction,
} from 'vscode-languageserver/node';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import type LintServer from './server.ts';
import * as utils from './utils.ts';

/**
 * Combines cached fixes, suggestions, and rule-disable edits for XO diagnostics.
 * Binding the server keeps cache access consistent with other document helpers.
 * Diagnostics from other servers must never receive XO-specific edits.
 * All actions use versioned edits when the client supports documentChanges.
 */
function getCodeactions(
  this: LintServer,
  textDocument: TextDocument,
  diagnostics: Diagnostic[],
  codeActions: CodeAction[] = [],
): CodeAction[] {
  const fixCache = this.documentFixCache.get(textDocument.uri);
  const suggestionsCache = this.documentSuggestionsCache.get(textDocument.uri);

  codeActions.push(...diagnostics
    .filter(diagnostic => diagnostic.source === 'XO')
    .flatMap<CodeAction>(diagnostic => {
      const diagnosticCodeActions: CodeAction[] = [];

      const edit = fixCache?.get(utils.computeKey(diagnostic));

      if (edit) {
        const range = Range.create(
          textDocument.positionAt(edit?.edit?.range?.[0]),
          textDocument.positionAt(edit?.edit?.range?.[1]),
        );
        diagnosticCodeActions.push({
          title: `Fix ${diagnostic.code} with XO`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: [
                TextEdit.replace(
                  range,
                  edit.edit.text ?? '',
                ),
              ],
            },
          },
        });
      }

      const suggestions = suggestionsCache?.get(utils.computeKey(diagnostic));

      if (suggestions) {
        diagnosticCodeActions.push(...suggestions.map(suggestion => ({
          title: `Suggestion ${diagnostic.code}: ${suggestion.desc}`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: [
                TextEdit.replace(
                  Range.create(
                    textDocument.positionAt(suggestion?.fix?.range?.[0]),
                    textDocument.positionAt(suggestion?.fix?.range?.[1]),
                  ),
                  suggestion.fix.text ?? '',
                ),
              ],
            },
          },
        })));
      }

      {
        const startPosition: Position = {
          line: diagnostic.range.start.line,
          character: uinteger.MAX_VALUE,
        };

        const lineText = textDocument.getText({
          start: Position.create(diagnostic.range.start.line, 0),
          end: Position.create(diagnostic.range.start.line, uinteger.MAX_VALUE),
        });

        const newText = lineText.includes('// eslint-disable-line')
          ? `, ${diagnostic.code}`
          : ` // eslint-disable-line ${diagnostic.code}`;
        const changes = [TextEdit.insert(startPosition, newText)];

        const ignoreAction: CodeAction = {
          title: `Ignore Rule ${diagnostic.code}: Same Line`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: changes,
            },
          },
        };

        diagnosticCodeActions.push(ignoreAction);
      }

      {
        const ignoreRange = {
          line: diagnostic.range.start.line,
          character: 0,
        };

        const lineText = textDocument.getText({
          start: Position.create(diagnostic.range.start.line, 0),
          end: Position.create(diagnostic.range.start.line, uinteger.MAX_VALUE),
        });

        const lineAboveText = textDocument.getText({
          start: Position.create(diagnostic.range.start.line - 1, 0),
          end: Position.create(diagnostic.range.start.line - 1, uinteger.MAX_VALUE),
        });

        const indentation = /^[\t ]*/v.exec(lineText)?.[0] ?? '';
        const textEdit = lineAboveText.includes('// eslint-disable-next-line')
          ? TextEdit.insert(
            Position.create(diagnostic.range.start.line - 1, uinteger.MAX_VALUE),
            `, ${diagnostic.code}`,
          )
          : TextEdit.insert(ignoreRange, `${indentation}// eslint-disable-next-line ${diagnostic.code}\n`);
        const changes = [textEdit];

        const ignoreAction: CodeAction = {
          title: `Ignore Rule ${diagnostic.code}: Line Above`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: changes,
            },
          },
        };

        diagnosticCodeActions.push(ignoreAction);
      }

      {
        const shebang = textDocument.getText(
          Range.create(Position.create(0, 0), Position.create(0, 2)),
        );

        const line = shebang === '#!' ? 1 : 0;

        const ignoreFileAction = {
          title: `Ignore Rule ${diagnostic.code}: Entire File`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: [
                TextEdit.insert(Position.create(line, 0), `/* eslint-disable ${diagnostic.code} */\n`),
              ],
            },
          },
        };

        diagnosticCodeActions.push(ignoreFileAction);
      }

      return diagnosticCodeActions;
    }));

  if (this.initializeParams?.capabilities.workspace?.workspaceEdit?.documentChanges) {
    for (const action of codeActions) {
      const edits = action.edit?.changes?.[textDocument.uri];
      if (edits === undefined) {
        continue;
      }

      action.edit = {
        documentChanges: [{
          textDocument: {uri: textDocument.uri, version: textDocument.version},
          edits,
        }],
      };
    }
  }

  return codeActions;
}

export default getCodeactions;

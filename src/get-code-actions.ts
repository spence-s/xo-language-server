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
 * Appends to the supplied action array and converts all its actions, including
 * prebuilt fix-all actions, to versioned edits when the client supports them.
 * Client diagnostics can lag behind synchronization, so only matching diagnostics
 * from the current lint context may authorize edits, including rule suppressions.
 */
function getCodeactions(
  this: LintServer,
  textDocument: TextDocument,
  diagnostics: Diagnostic[],
  codeActions: CodeAction[] = [],
): CodeAction[] {
  const fixCache = this.cacheManager.documentFixCache.get(textDocument.uri);
  const suggestionsCache = this.cacheManager.documentSuggestionsCache.get(textDocument.uri);
  const cached = this.cacheManager.documentDiagnosticsCache.get(textDocument.uri);

  const currentDiagnostics = cached?.document === textDocument
    && cached.version === textDocument.version
    && cached.revision === this.cacheManager.configurationRevision
    ? cached.diagnostics
    : [];

  /**
   * Keep each diagnostic's validated edits together before versioning the batch.
   */
  const diagnosticActions = diagnostics.flatMap(candidate => {
    if (candidate.source !== 'XO') {
      return [];
    }

    const key = utils.computeKey(candidate);
    const diagnostic = currentDiagnostics.find(current => utils.computeKey(current) === key && current.message === candidate.message);
    if (diagnostic === undefined) {
      return [];
    }

    const actions: CodeAction[] = [];

    const edit = fixCache?.get(key);

    if (edit) {
      const range = Range.create(
        textDocument.positionAt(edit.edit.range[0]),
        textDocument.positionAt(edit.edit.range[1]),
      );
      actions.push({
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

    const suggestions = suggestionsCache?.get(key);

    if (suggestions) {
      for (const suggestion of suggestions) {
        const range = Range.create(
          textDocument.positionAt(suggestion.fix.range[0]),
          textDocument.positionAt(suggestion.fix.range[1]),
        );
        actions.push({
          title: `Suggestion ${diagnostic.code}: ${suggestion.desc}`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: {
            changes: {
              [textDocument.uri]: [
                TextEdit.replace(
                  range,
                  suggestion.fix.text ?? '',
                ),
              ],
            },
          },
        });
      }
    }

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

    actions.push({
      title: `Ignore Rule ${diagnostic.code}: Same Line`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [textDocument.uri]: [TextEdit.insert(startPosition, newText)],
        },
      },
    });

    const ignoreRange = {
      line: diagnostic.range.start.line,
      character: 0,
    };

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

    actions.push({
      title: `Ignore Rule ${diagnostic.code}: Line Above`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [textDocument.uri]: [textEdit],
        },
      },
    });

    const shebang = textDocument.getText(
      Range.create(Position.create(0, 0), Position.create(0, 2)),
    );

    const line = shebang === '#!' ? 1 : 0;

    actions.push({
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
    });
    return actions;
  });
  codeActions.push(...diagnosticActions);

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

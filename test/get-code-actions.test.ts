import {test, describe, type TestContext} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {
  CodeAction,
  Diagnostic,
  Range,
  Position,
  DiagnosticSeverity,
  CodeActionKind,
} from 'vscode-languageserver';
import getCodeactions from '../src/get-code-actions.ts';
import type LintServer from '../src/server.ts';

const testTextDocument: TextDocument = TextDocument.create(
  'file:///test.ts',
  'javascript',
  1,
  'const foo = 1;\nconst bar = 2;\n',
);

const server = {
  documentFixCache: new Map(),
  documentSuggestionsCache: new Map(),
  documentDiagnosticsCache: new Map(),
  configurationRevision: 0,
} as unknown as LintServer;

void describe('getCodeactions:', () => {
  void test('Server is a function', (t: TestContext) => {
    t.assert.strictEqual(typeof getCodeactions, 'function');
  });

  void test('ignores non xo code actions', (t: TestContext) => {
    const diagnostic = Diagnostic.create(
      Range.create(Position.create(0, 0), Position.create(0, 0)),
      'test message',
      DiagnosticSeverity.Error,
      'test',
      'non-xo',
    );

    const codeAction = getCodeactions.call(server, testTextDocument, [diagnostic]);

    t.assert.deepStrictEqual(codeAction, []);
  });

  void describe('Disable rule actions:', () => {
    const diagnostic = Diagnostic.create(
      Range.create(Position.create(0, 0), Position.create(0, 0)),
      'test message',
      DiagnosticSeverity.Error,
      'test-rule',
      'XO',
    );

    server.documentDiagnosticsCache.set(testTextDocument.uri, {
      document: testTextDocument,
      version: testTextDocument.version,
      revision: server.configurationRevision,
      diagnostics: [diagnostic],
    });

    void test('Creates ignore same line code action', (t: TestContext) => {
      const codeActions = getCodeactions.call(server, testTextDocument, [diagnostic]);
      t.assert.strictEqual(Array.isArray(codeActions) && codeActions.length === 3, true);
      const codeAction = codeActions.find(
        action => action.title === `Ignore Rule ${diagnostic.code}: Same Line`,
      );
      t.assert.strictEqual(codeAction?.kind, CodeActionKind.QuickFix);
      t.assert.strictEqual(
        codeAction?.edit?.changes?.[testTextDocument.uri]?.[0]?.newText,
        ` // eslint-disable-line ${diagnostic.code}`,
      );
    });

    void test('Creates ignore line above code action', (t: TestContext) => {
      const codeActions = getCodeactions.call(server, testTextDocument, [diagnostic]);
      const codeAction = codeActions.find(
        action => action.title === `Ignore Rule ${diagnostic.code}: Line Above`,
      );
      t.assert.strictEqual(codeAction?.kind, CodeActionKind.QuickFix);
      t.assert.strictEqual(
        codeAction?.edit?.changes?.[testTextDocument.uri]?.[0]?.newText,
        `// eslint-disable-next-line ${diagnostic.code}\n`,
      );
    });

    void test('Creates ignore entire file code action', (t: TestContext) => {
      const codeActions = getCodeactions.call(server, testTextDocument, [diagnostic]);
      const codeAction = codeActions.find(
        action => action.title === `Ignore Rule ${diagnostic.code}: Entire File`,
      );
      t.assert.strictEqual(codeAction?.kind, CodeActionKind.QuickFix);
      t.assert.strictEqual(
        codeAction?.edit?.changes?.[testTextDocument.uri]?.[0]?.newText,
        `/* eslint-disable ${diagnostic.code} */\n`,
      );
    });
  });
});

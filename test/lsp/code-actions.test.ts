import process from 'node:process';
import {
  after,
  beforeEach,
  describe,
  test,
  type Mock,
  type TestContext,
} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {
  Position,
  Diagnostic,
  CodeActionKind,
  type CodeActionParams,
  type Range,
  type TextDocumentIdentifier,
} from 'vscode-languageserver';
import Server from '../../src/server.ts';
// eslint-disable-next-line node-test/no-import-test-files -- This shared helper contains no tests for the Node runner to execute.
import {
  getCodeActionParameters,
  getIgnoreSameLineCodeAction,
  getIgnoreNextLineCodeAction,
  getIgnoreFileCodeAction,
} from '../stubs.ts';

// Server construction deliberately follows the production argv transport path.
process.argv.push('--stdio');

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

type CodeActionTestServer = Omit<Server, 'documents'> & {
  getDocumentFormatting: Mock<Server['getDocumentFormatting']>;
  documents: Map<string, TextDocument> & {all?: typeof Map.prototype.values};
  getDocumentConfig: Mock<Server['getDocumentConfig']>;
};

void describe('Server code actions', () => {
  const documents: Map<string, TextDocument> & {all?: typeof Map.prototype.values} = new Map([
    ['uri', TextDocument.create('uri', 'javascript', 1, 'content')],
    ['uri/node_modules', TextDocument.create('uri/node_modules', 'javascript', 1, 'content')],
  ]);
  documents.all = documents.values;

  // @ts-expect-error The test fixture intentionally replaces readonly server dependencies with mocks.
  const server: CodeActionTestServer = new Server();
  Object.defineProperties(server, {
    documents: {value: documents},
  });

  /**
	 * Gives each test fresh context-owned mocks while reusing the suite's LSP
	 * connection, which avoids accumulating stream listeners between tests.
	 */
  beforeEach(async context => {
    const t = context as TestContext;
    await server.handleInitialize({processId: null, rootUri: null, capabilities: {}});
    server.handleInitialized();
    t.mock.method(server.logger, 'info', noop);
    t.mock.method(server, 'getDocumentFormatting');
    t.mock.method(server, 'getDocumentConfig', async () => ({enable: true}));
    const document = documents.get('uri')!;
    server.cacheManager.documentDiagnosticsCache.set(document.uri, {
      document, version: document.version, revision: server.cacheManager.configurationRevision,
      diagnostics: getCodeActionParameters().context.diagnostics,
    });
  });

  /**
	 * Shuts down the shared queue and connection after every test in this file
	 * has completed so no LSP resources remain active after the suite exits.
	 */
  after(async () => {
    await server.handleShutdown();
    server.connection.dispose();
  });

  void test('Server.handleCodeActionRequest is a function', (t: TestContext) => {
    t.assert.strictEqual(typeof server.handleCodeActionRequest, 'function');
  });

  void test('Server.handleCodeActionRequest returns an empty array if no code actions are available', async (t: TestContext) => {
    const textDocument: TextDocumentIdentifier = {uri: 'uri'};
    const range: Range = {start: Position.create(0, 0), end: Position.create(0, 0)};
    const mockCodeActionParameters: CodeActionParams = {
      textDocument,
      range,
      context: {diagnostics: [Diagnostic.create(range, 'test message', 1, 'test', 'test')]},
    };
    const codeActions = await server.handleCodeActionRequest(mockCodeActionParameters);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.deepStrictEqual(codeActions, []);
  });

  /**
   * Fix-all delegates to formatting while retaining the request's original state.
   */
  void test('codeActionKind source.fixAll calls getDocumentFormatting for the document', async (t: TestContext) => {
    const textDocument: TextDocumentIdentifier = {uri: 'uri'};
    const range: Range = {start: Position.create(0, 0), end: Position.create(0, 0)};
    const mockCodeActionParameters: CodeActionParams = {
      textDocument,
      range,
      context: {
        diagnostics: [Diagnostic.create(range, 'test message', 1, 'test', 'test')],
        only: ['source.fixAll'],
      },
    };
    const codeActions = await server.handleCodeActionRequest(mockCodeActionParameters);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.deepStrictEqual(codeActions, [
      {
        title: 'Fix all XO auto-fixable problems',
        kind: 'source.fixAll',
        edit: {changes: {uri: []}},
      },
    ]);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.strictEqual(server.getDocumentFormatting.mock.callCount(), 1);
    t.assert.deepStrictEqual(server.getDocumentFormatting.mock.calls[0]?.arguments.slice(0, 1), ['uri']);
  });

  /**
   * Fix-all delegates to formatting while retaining the request's original state.
   */
  void test('codeActionKind source.fixAll.xo calls getDocumentFormatting for the document', async (t: TestContext) => {
    const textDocument: TextDocumentIdentifier = {uri: 'uri'};
    const range: Range = {start: Position.create(0, 0), end: Position.create(0, 0)};
    const mockCodeActionParameters: CodeActionParams = {
      textDocument,
      range,
      context: {
        diagnostics: [Diagnostic.create(range, 'test message', 1, 'test', 'test')],
        only: ['source.fixAll.xo'],
      },
    };
    const codeActions = await server.handleCodeActionRequest(mockCodeActionParameters);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.deepStrictEqual(codeActions, [
      {
        title: 'Fix all XO auto-fixable problems',
        kind: 'source.fixAll.xo',
        edit: {changes: {uri: []}},
      },
    ]);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.strictEqual(server.getDocumentFormatting.mock.callCount(), 1);
    t.assert.deepStrictEqual(server.getDocumentFormatting.mock.calls[0]?.arguments.slice(0, 1), ['uri']);
  });

  void test('codeActionKind only source.quickfix does not call getDocumentFormatting for the document', async (t: TestContext) => {
    const textDocument: TextDocumentIdentifier = {uri: 'uri'};
    const range: Range = {start: Position.create(0, 0), end: Position.create(0, 0)};
    const mockCodeActionParameters: CodeActionParams = {
      textDocument,
      range,
      context: {
        diagnostics: [Diagnostic.create(range, 'test message', 1, 'test', 'test')],
        only: ['source.quickfix'],
      },
    };
    const codeActions = await server.handleCodeActionRequest(mockCodeActionParameters);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.deepStrictEqual(codeActions, []);
    t.assert.strictEqual(server.getDocumentFormatting.mock.callCount(), 0);
  });

  void test('codeAction without "only" does not call getDocumentFormatting for the document', async (t: TestContext) => {
    const textDocument: TextDocumentIdentifier = {uri: 'uri'};
    const range: Range = {start: Position.create(0, 0), end: Position.create(0, 0)};
    const mockCodeActionParameters: CodeActionParams = {
      textDocument,
      range,
      context: {
        diagnostics: [Diagnostic.create(range, 'test message', 1, 'test', 'test')],
      },
    };
    const codeActions = await server.handleCodeActionRequest(mockCodeActionParameters);
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.deepStrictEqual(codeActions, []);
    t.assert.strictEqual(server.getDocumentFormatting.mock.callCount(), 0);
  });

  void test('codeAction without "only" produces quickfix code actions', async (t: TestContext) => {
    const codeActions = await server.handleCodeActionRequest(getCodeActionParameters());

    t.assert.deepStrictEqual(codeActions, [
      getIgnoreSameLineCodeAction(),
      getIgnoreNextLineCodeAction(),
      getIgnoreFileCodeAction(),
    ]);
  });

  void test('codeAction with only quickfix produces quickfix code actions', async (t: TestContext) => {
    const parameters = getCodeActionParameters();
    parameters.context.only = [CodeActionKind.QuickFix];
    const codeActions = await server.handleCodeActionRequest(parameters);

    t.assert.deepStrictEqual(codeActions, [
      getIgnoreSameLineCodeAction(),
      getIgnoreNextLineCodeAction(),
      getIgnoreFileCodeAction(),
    ]);
  });

  void test('codeAction with only quickfix returns no actions when XO is disabled', async (t: TestContext) => {
    const parameters = getCodeActionParameters();
    parameters.context.only = [CodeActionKind.QuickFix];
    t.mock.method(server, 'getDocumentConfig', async () => ({enable: false}));
    const codeActions = await server.handleCodeActionRequest(parameters);

    t.assert.strictEqual(codeActions, undefined);
  });
});

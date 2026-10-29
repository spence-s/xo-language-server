import process from 'node:process';
import {describe, test, type TestContext} from 'node:test';
import {TextDocumentSyncKind, type ClientCapabilities, type InitializeParams} from 'vscode-languageserver';
import {TextDocument} from 'vscode-languageserver-textdocument';
import Server from '../../src/server.ts';

// Server construction deliberately follows the production argv transport path.
process.argv.push('--stdio');

/**
 * Exercises the real initialization boundary with both legacy and modern client
 * capabilities. Reusing the connection also checks that each initialization
 * response is rebuilt rather than retaining the previous client's features.
 */
void describe('Server.handleInitialize', () => {
  const server = new Server();
  /**
   * Legacy clients still receive static synchronization and formatting support.
   * Literal-only code actions must not be offered as command-based actions.
   */
  void test('advertises baseline features for empty client capabilities', async (t: TestContext) => {
    const parameters: InitializeParams = {processId: null, rootUri: null, capabilities: {}};
    const result = await server.handleInitialize(parameters);
    t.assert.deepStrictEqual(result, {
      capabilities: {
        textDocumentSync: {openClose: true, change: TextDocumentSyncKind.Incremental},
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        codeActionProvider: false,
      },
      serverInfo: {name: 'xo-language-server'},
    });
    t.assert.strictEqual(server.initializeParams, parameters);
  });

  for (const workspace of [{}, {configuration: true}, {workspaceFolders: false}, {workspaceFolders: true}]) {
    /**
     * Project discovery uses document paths, not the client's workspace folders.
     * Configuration support must not cause unused folder support to be advertised.
     */
    void test(`omits workspace folder support for ${JSON.stringify(workspace)}`, async (t: TestContext) => {
      const {capabilities} = await server.handleInitialize({
        processId: null,
        rootUri: null,
        capabilities: {workspace},
      });
      t.assert.strictEqual(capabilities.workspace, undefined);
    });
  }

  for (const codeAction of [{}, {dynamicRegistration: false}, {dynamicRegistration: true}]) {
    /**
     * Dynamic registration support does not imply that literal CodeAction
     * responses are accepted. The server has no legacy Command fallback.
     */
    void test(`does not offer literal actions for ${JSON.stringify(codeAction)}`, async (t: TestContext) => {
      const {capabilities} = await server.handleInitialize({
        processId: null,
        rootUri: null,
        capabilities: {textDocument: {codeAction}},
      });
      t.assert.strictEqual(capabilities.codeActionProvider, false);
    });
  }

  for (const isDynamicRegistration of [false, true]) {
    for (const valueSet of [[], ['quickfix'], ['source'], ['source.fixAll.xo']]) {
      /**
       * Literal-capable clients accept unknown kinds with a graceful fallback.
       * Neither valueSet nor dynamic registration should hide implemented kinds,
       * and optional resolve support must not advertise a nonexistent handler.
       */
      void test(`offers static literal actions with dynamicRegistration=${isDynamicRegistration}, valueSet=${JSON.stringify(valueSet)}`, async (t: TestContext) => {
        const clientCapabilities: ClientCapabilities = {
          textDocument: {
            synchronization: {dynamicRegistration: isDynamicRegistration},
            formatting: {dynamicRegistration: isDynamicRegistration},
            rangeFormatting: {dynamicRegistration: isDynamicRegistration, rangesSupport: true},
            codeAction: {
              dynamicRegistration: isDynamicRegistration,
              codeActionLiteralSupport: {codeActionKind: {valueSet}},
              resolveSupport: {properties: ['edit']},
            },
          },
        };
        const {capabilities} = await server.handleInitialize({
          processId: null,
          rootUri: null,
          capabilities: clientCapabilities,
        });
        t.assert.deepStrictEqual(capabilities, {
          textDocumentSync: {openClose: true, change: TextDocumentSyncKind.Incremental},
          documentFormattingProvider: true,
          documentRangeFormattingProvider: true,
          codeActionProvider: {codeActionKinds: ['quickfix', 'source.fixAll', 'source.fixAll.xo']},
        });
        t.assert.deepStrictEqual(clientCapabilities.textDocument?.codeAction?.codeActionLiteralSupport?.codeActionKind.valueSet, valueSet);
      });
    }
  }

  // LSP encoding names use hyphens, unlike Node's preferred Buffer encoding names.
  // eslint-disable-next-line unicorn/text-encoding-identifier-case
  for (const positionEncodings of [[], ['utf-8'], ['utf-8', 'utf-16'], ['utf-32']]) {
    /**
     * LSP clients must always support UTF-16, even when it is absent from their
     * preference list. Omitting the server encoding selects that protocol default
     * rather than claiming UTF-8 or UTF-32 positions the implementation cannot use.
     */
    void test(`retains UTF-16 positions for ${JSON.stringify(positionEncodings)}`, async (t: TestContext) => {
      const {capabilities} = await server.handleInitialize({
        processId: null,
        rootUri: null,
        capabilities: {general: {positionEncodings}},
      });
      t.assert.strictEqual(capabilities.positionEncoding ?? 'utf-16', 'utf-16');
    });
  }
});

/**
 * Protects the server entry points that schedule linting. Premature work
 * must not mutate caches, query client configuration, or be replayed when the
 * handshake completes; only a valid initialized notification enables linting.
 */
void test('document work waits for the initialized notification', async (t: TestContext) => {
  const server = new Server();
  t.after(() => {
    server.queue.end();
    server.connection.dispose();
  });
  const configuration = t.mock.method(server, 'getDocumentConfig');
  const diagnostics = t.mock.method(server.connection, 'sendDiagnostics');
  const queued = t.mock.method(server.queue, 'push');
  const document = TextDocument.create('file:///example.js', 'javascript', 1, 'const x = 1;');
  server.cacheManager.configurationCache.set(document.uri, {enable: true});

  t.assert.strictEqual(server.isInitialized, false);
  server.handleInitialized();
  t.assert.strictEqual(server.isInitialized, false);
  await server.handleInitialize({
    processId: null, rootUri: null, capabilities: {}, initializationOptions: {enable: true},
  });
  t.assert.strictEqual(server.isInitialized, false);

  await server.lintDocuments([document]);
  server.handleDocumentsOnDidChangeContent({document});
  await server.handleDidChangeConfiguration({settings: {xo: {enable: false}}});
  await server.handleDocumentsOnDidClose({document});
  t.assert.strictEqual(configuration.mock.callCount(), 0);
  t.assert.strictEqual(diagnostics.mock.callCount(), 0);
  t.assert.strictEqual(queued.mock.callCount(), 0);
  t.assert.strictEqual(server.cacheManager.configurationCache.get(document.uri)?.enable, true);
  t.assert.deepStrictEqual(server.fallbackSettings, {enable: true});

  server.handleInitialized();
  server.handleInitialized();
  t.assert.strictEqual(server.isInitialized, true);
  t.assert.strictEqual(queued.mock.callCount(), 0);
  t.assert.strictEqual(configuration.mock.callCount(), 0);
});

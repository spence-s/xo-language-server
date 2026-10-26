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
import type {Connection} from 'vscode-languageserver';
import Server from '../../src/server.ts';

// Server construction deliberately follows the production argv transport path.
process.argv.push('--stdio');

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

type DocumentSyncTestServer = Omit<
  Server,
	'lintDocument' | 'documents' | 'connection' | 'logger' | 'getDocumentConfig'
> & {
  lintDocument: Mock<Server['lintDocument']>;
  logger: Omit<Server['logger'], 'info'> & {
    info: Mock<Server['logger']['info']>;
  };
  documents: Map<string, TextDocument> & {all?: typeof Map.prototype.values};
  getDocumentConfig: Mock<Server['getDocumentConfig']>;
  connection: Omit<Connection, 'sendDiagnostics'> & {
    sendDiagnostics: Mock<Connection['sendDiagnostics']>;
  };
};

void describe('Server documents syncing', () => {
  const documents: Map<string, TextDocument> & {all?: typeof Map.prototype.values} = new Map([
    ['uri', TextDocument.create('uri', 'javascript', 1, 'content')],
    ['uri/node_modules', TextDocument.create('uri/node_modules', 'javascript', 1, 'content')],
  ]);
  documents.all = documents.values;

  // @ts-expect-error The test fixture intentionally replaces readonly server dependencies with mocks.
  const server: DocumentSyncTestServer = new Server();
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
    t.mock.method(server, 'lintDocument', noop);
    t.mock.method(server, 'getDocumentConfig', async () => ({enable: true}));
    t.mock.method(server.connection, 'sendDiagnostics', noop);
  });

  /**
	 * Shuts down the shared queue and connection after every test in this file
	 * has completed so no LSP resources remain active after the suite exits.
	 */
  after(async () => {
    await server.handleShutdown();
    server.connection.dispose();
  });

  void test('Server.handleDocumentsOnDidChangeContent is a function', (t: TestContext) => {
    t.assert.strictEqual(typeof server.handleDocumentsOnDidChangeContent, 'function');
  });

  void test('Server.handleDocumentsOnDidChangeContent calls lintDocument', async (t: TestContext) => {
    server.handleDocumentsOnDidChangeContent({
      document: TextDocument.create('uri', 'javascript', 1, 'content'),
    });
    await new Promise(resolve => {
      server.queue.addEventListener('end', () => {
        resolve(undefined);
      }, {once: true});
    });
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.strictEqual(server.lintDocument.mock.callCount(), 1);
  });

  void test('Server.handleDocumentsOnDidChangeContent does not lint document if version is mismatched', async (t: TestContext) => {
    server.handleDocumentsOnDidChangeContent({
      document: TextDocument.create('uri', 'javascript', 2, 'content'),
    });
    await new Promise(resolve => {
      server.queue.addEventListener('end', () => {
        resolve(undefined);
      }, {once: true});
    });
    t.assert.strictEqual(server.lintDocument.mock.callCount(), 0);
  });

  /**
   * Verify excluded dependencies are skipped and reported through the remote
   * logger rather than the removed server-level logging method.
   */
  void test('Server.handleDocumentsOnDidChangeContent does not lint document if document is in node_modules and logs message', async (t: TestContext) => {
    server.handleDocumentsOnDidChangeContent({
      document: TextDocument.create('uri/node_modules', 'javascript', 1, 'content'),
    });
    await new Promise(resolve => {
      server.queue.addEventListener('end', () => {
        resolve(undefined);
      }, {once: true});
    });
    t.assert.strictEqual(server.logger.info.mock.callCount(), 1);
    t.assert.strictEqual(server.logger.info.mock.calls[0]?.arguments[0], 'skipping node_modules file');
    t.assert.strictEqual(server.lintDocument.mock.callCount(), 0);
  });

  void test('Server.handleDocumentsOnDidClose sends empty diagnostics for closed file', async (t: TestContext) => {
    await server.handleDocumentsOnDidClose({
      document: TextDocument.create('uri', 'javascript', 1, 'content'),
    });
    t.assert.strictEqual(server.connection.sendDiagnostics.mock.callCount(), 1);
    t.assert.deepStrictEqual(server.connection.sendDiagnostics.mock.calls[0]?.arguments[0], {
      uri: 'uri',
      diagnostics: [],
    });
  });

  void test('Server.handleDocumentOnDidChangeContent does not send diagnostics if xo is disabled', async (t: TestContext) => {
    t.mock.method(server, 'getDocumentConfig', async () => ({enable: false}));
    server.handleDocumentsOnDidChangeContent({
      document: TextDocument.create('uri', 'javascript', 1, 'content'),
    });
    await new Promise(resolve => {
      server.queue.addEventListener('end', () => {
        resolve(undefined);
      }, {once: true});
    });
    t.assert.strictEqual(server.getDocumentConfig.mock.callCount(), 1);
    t.assert.strictEqual(server.connection.sendDiagnostics.mock.callCount(), 0);
  });
});

import process from 'node:process';
import path from 'node:path';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {test, type TestContext} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {URI} from 'vscode-uri';
import {ResponseError, LSPErrorCodes} from 'vscode-languageserver/node';
import Server from '../../src/server.ts';
import {xoStatusNotification} from '../../src/report-status.ts';

process.argv.push('--stdio');

/**
 * Exercises configuration failure through discovery, XO, diagnostics, and the
 * protocol output boundary. Recovery uses a controlled XO implementation because
 * Node caches failed ESM imports; config hot reload is not part of status support.
 * Startup options enable formatting and supply validation settings without relying
 * on mutable settings fields on the server.
 */
void test('XO failures log errors and publish project status without capability negotiation without popups', async (t: TestContext) => {
  const root = await mkdtemp(path.join(process.cwd(), '.test-status-'));
  const server = new Server();
  const originalCwd = process.cwd();
  const initializationOptions = {
    enable: true,
    format: {enable: true},
    validate: ['javascript'],
    path: path.join(originalCwd, 'node_modules/xo/dist/index.js'),
  };
  await server.handleInitialize({
    processId: null,
    rootUri: null,
    capabilities: {},
    initializationOptions,
  });
  server.handleInitialized();
  t.after(async () => {
    await server.handleShutdown();
    server.connection.dispose();
    await rm(root, {recursive: true, force: true});
  });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({devDependencies: {xo: '*'}}));
  await writeFile(path.join(root, 'xo.config.mjs'), 'export default [;');
  const document = TextDocument.create(URI.file(path.join(root, 'example.js')).toString(), 'javascript', 1, 'const x = 1;');
  const other = TextDocument.create(URI.file(path.join(root, 'other.js')).toString(), 'javascript', 1, 'const y = 1;');
  const documents = new Map([[document.uri, document], [other.uri, other]]);
  Object.defineProperty(server, 'documents', {value: documents});
  const notifications = t.mock.method(server.connection, 'sendNotification', async () => undefined);
  const logs = t.mock.method(server.connection.console, 'error', () => undefined);
  const popups = t.mock.method(server.connection.window, 'showErrorMessage', async () => undefined);
  const diagnostics = t.mock.method(server.connection, 'sendDiagnostics', async () => undefined);
  t.mock.method(server.logger, 'info', () => undefined);

  // Status is sent without experimental capability negotiation.
  await server.lintDocument(document);
  t.assert.strictEqual(logs.mock.callCount(), 1);
  t.assert.match(String(logs.mock.calls[0]?.arguments[0]), /Error resolving XO config/v);
  t.assert.strictEqual(notifications.mock.callCount(), 1);
  await server.lintDocument(document);
  await server.lintDocument(other);
  t.assert.strictEqual(notifications.mock.callCount(), 1);
  const [method, failure] = notifications.mock.calls[0]!.arguments;
  t.assert.strictEqual(method, xoStatusNotification);
  t.assert.strictEqual((failure as {scopeUri: string}).scopeUri, URI.file(root).toString());
  t.assert.strictEqual((failure as {state: string}).state, 'error');
  t.assert.deepStrictEqual(diagnostics.mock.calls.at(-1)?.arguments[0]?.diagnostics, []);
  t.assert.strictEqual(popups.mock.callCount(), 0);

  // Disabled and skipped documents must not clear a project failure.
  server.cacheManager.configurationCache.set(document.uri, {enable: false});
  await server.lintDocument(document);
  t.assert.strictEqual(notifications.mock.callCount(), 1);
  initializationOptions.validate = [];
  server.cacheManager.configurationCache.clear();
  await server.lintDocument(document);
  t.assert.strictEqual(notifications.mock.callCount(), 1);
  initializationOptions.validate = ['javascript'];
  server.cacheManager.configurationCache.clear();

  const resolve = t.mock.method(server, 'resolveXo', async () => ({
    version: '5.0.0', xo: {
    /**
     * Models a successful XO retry without relying on failed ESM imports being
     * evicted. The real getLintResults path still owns successful execution status.
     */
      async lintText() {
        return {
          cwd: root, results: [], rulesMeta: {}, errorCount: 0, warningCount: 0, fixableErrorCount: 0, fixableWarningCount: 0,
        };
      },
    },
  }));
  await server.lintDocument(document);
  t.assert.deepStrictEqual(notifications.mock.calls[1]?.arguments, [xoStatusNotification, {scopeUri: URI.file(root).toString(), state: 'ready'}]);
  await server.lintDocument(other);
  t.assert.strictEqual(notifications.mock.callCount(), 2);
  resolve.mock.restore();
  await server.lintDocument(document);
  t.assert.strictEqual(notifications.mock.callCount(), 3);

  // Requests must settle even when a dependency throws something other than Error.
  t.mock.method(server, 'getDocumentFormatting', async () => {
    throw 'unexpected failure'; // eslint-disable-line @typescript-eslint/only-throw-error
  });
  await t.assert.rejects(server.handleAllFixesRequest({textDocument: document}), /unexpected failure/v);
  server.cacheManager.configurationCache.clear();
  await t.assert.rejects(server.handleDocumentFormattingRequest({textDocument: document, options: {tabSize: 2, insertSpaces: true}}, {isCancellationRequested: false} as never), /unexpected failure/v);
  const count = notifications.mock.callCount();
  await t.assert.rejects(
    server.handleCodeActionRequest({
      textDocument: document,
      range: {start: {line: 0, character: 0}, end: {line: 0, character: 0}},
      context: {diagnostics: []},
    }, {isCancellationRequested: true} as never),
    (error: unknown) => error instanceof ResponseError && error.code === LSPErrorCodes.RequestCancelled,
  );
  t.assert.strictEqual(notifications.mock.callCount(), count);
});

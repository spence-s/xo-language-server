import process from 'node:process';
import {test, type TestContext} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import Server from '../../src/server.ts';
import type {XoResult} from '../../src/types.ts';

process.argv.push('--stdio');

/**
 * The queue serializes lint jobs, not synchronization. Advance the live document
 * while the first job awaits linting, then verify both jobs receive stable text
 * and only the current job is allowed to publish diagnostics and cached fixes.
 */
void test('document changes queue stable text and version pairs for linting', async (t: TestContext) => {
  const server = new Server();
  await server.handleInitialize({processId: null, rootUri: null, capabilities: {}});
  server.handleInitialized();
  const document = TextDocument.create('file:///example.js', 'javascript', 1, 'bad();');
  Object.defineProperty(server, 'documents', {value: new Map([[document.uri, document]])});
  t.mock.method(server, 'getDocumentConfig', async () => ({enable: true}));
  const diagnostics = t.mock.method(server.connection, 'sendDiagnostics', async () => undefined);
  t.after(async () => {
    await server.handleShutdown();
    server.connection.dispose();
  });

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const analyzed: string[] = [];
  /**
   * Holds the first lint across a real in-place document update. Reading its
   * input after release catches accidental retention of the live document.
   */
  t.mock.method(server, 'getLintResults', async (snapshot: TextDocument): Promise<XoResult> => {
    if (snapshot.version === 1) {
      started.resolve();
      await release.promise;
    }

    analyzed.push(snapshot.getText());
    return {
      cwd: process.cwd(),
      results: [{
        filePath: '/example.js',
        messages: [{
          ruleId: 'test-rule', severity: 2, message: 'Bad call', line: 1, column: 1,
          fix: {range: [0, 3], text: 'good'},
        }],
        suppressedMessages: [], usedDeprecatedRules: [],
        errorCount: 1, warningCount: 0, fatalErrorCount: 0, fixableErrorCount: 1, fixableWarningCount: 0,
      }],
      rulesMeta: {}, errorCount: 1, warningCount: 0, fixableErrorCount: 1, fixableWarningCount: 0,
    };
  });

  const finished = new Promise(resolve => {
    server.queue.addEventListener('end', resolve, {once: true});
  });
  server.handleDocumentsOnDidChangeContent({document});
  await started.promise;
  TextDocument.update(document, [{text: 'newer();'}], 2);
  server.handleDocumentsOnDidChangeContent({document});
  release.resolve();
  await finished;

  t.assert.deepStrictEqual(analyzed, ['bad();', 'newer();']);
  t.assert.deepStrictEqual(diagnostics.mock.calls.map(call => call.arguments[0]?.version), [2]);
  t.assert.strictEqual(server.cacheManager.documentFixCache.get(document.uri)?.values().next().value?.documentVersion, 2);
});

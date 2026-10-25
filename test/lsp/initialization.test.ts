import process from 'node:process';
import {describe, test, type TestContext} from 'node:test';
import Server from '../../src/server.ts';

// Server construction deliberately follows the production argv transport path.
process.argv.push('--stdio');

void describe('Server.handleInitialize', () => {
  const server = new Server();

  void test('Server.handleInitialize is a function', (t: TestContext) => {
    t.assert.strictEqual(typeof server.handleInitialize, 'function');
  });

  void test('InitializeResult matches snapshot', async (t: TestContext) => {
    const result = await server.handleInitialize();
    t.assert.deepStrictEqual(result, {
      capabilities: {
        workspace: {workspaceFolders: {supported: true}},
        textDocumentSync: {openClose: true, change: 2},
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        codeActionProvider: {codeActionKinds: ['quickfix', 'source.fixAll', 'source.fixAll.xo']},
      },
    });
  });
});

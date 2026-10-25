import process from 'node:process';
import {test, describe, type TestContext} from 'node:test';
import Server from '../src/server.ts';
import {makeDiagnostic} from '../src/utils.ts';

// Server construction deliberately follows the production argv transport path.
process.argv.push('--stdio');

void describe('Server', () => {
  void test('Server is a function', (t: TestContext) => {
    t.assert.strictEqual(typeof Server, 'function');
  });

  void test('Server can instantiate', (t: TestContext) => {
    const server = new Server();
    t.assert.strictEqual(typeof server, 'object');
  });

  /**
	 * Protects the LSP boundary from zero-based locations emitted by synthetic
	 * ESLint messages and rules such as eslint-comments/require-description.
	 */
  void test('diagnostic locations never become negative', (t: TestContext) => {
    const diagnostic = makeDiagnostic({
      ruleId: null,
      severity: 1,
      message: 'Synthetic ESLint message',
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 0,
    });

    t.assert.deepStrictEqual(diagnostic.range, {
      start: {line: 0, character: 0},
      end: {line: 0, character: 0},
    });
  });
});

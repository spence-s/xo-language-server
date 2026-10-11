import process from 'node:process';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test, type TestContext} from 'node:test';
import {
  createProtocolConnection,
  type InitializeResult,
  type PublishDiagnosticsParams,
  type CodeAction,
  type TextEdit,
} from 'vscode-languageserver/node';
import {TextDocument} from 'vscode-languageserver-textdocument';

const cli = fileURLToPath(new URL('../../dist/src/cli.js', import.meta.url));

/**
 * Exercises CLI metadata and invalid arguments as subprocesses so the published
 * entry point cannot accidentally start an LSP listener for help or version.
 * Startup errors must remain on stderr rather than corrupting the stdio stream.
 */
void test('compiled CLI exposes help/version and rejects unsupported transports', (t: TestContext) => {
  const help = spawnSync(process.execPath, [cli, '--help'], {encoding: 'utf8', timeout: 10_000});
  t.assert.strictEqual(help.status, 0);
  t.assert.match(help.stdout, /Usage: xo-language-server/v);
  t.assert.strictEqual(help.stderr, '');

  const version = spawnSync(process.execPath, [cli, '--version'], {encoding: 'utf8', timeout: 10_000});
  t.assert.strictEqual(version.status, 0);
  t.assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/v);
  t.assert.strictEqual(version.stderr, '');

  const invalid = spawnSync(process.execPath, [cli, '--socket', '1234'], {encoding: 'utf8', timeout: 10_000});
  t.assert.strictEqual(invalid.status, 1);
  t.assert.strictEqual(invalid.stdout, '');
  t.assert.match(invalid.stderr, /Unknown option/v);
});

for (const isSupportsConfiguration of [false, true]) {
  /**
   * Drives the compiled server through actual LSP messages against a temporary
   * project using real XO. Both client configuration modes must work without
   * VS Code defaults, and source fix-all must not require client diagnostics.
   * Cleanup always terminates the process and removes the temporary workspace.
   */
  void test(`stdio CLI lint/fix/format lifecycle (workspace/configuration=${isSupportsConfiguration})`, {timeout: 30_000}, async (t: TestContext) => {
    const workspace = await mkdtemp(path.join(process.cwd(), '.test-workspace-cli-'));
    t.after(async () => {
      await rm(workspace, {recursive: true, force: true});
    });
    const originalText = 'console.log("test");\n';
    const fixedText = 'console.log(\'test\');\n';
    const documentPath = path.join(workspace, 'example.js');
    const uri = pathToFileURL(documentPath).href;
    await Promise.all([
      writeFile(path.join(workspace, 'package.json'), JSON.stringify({type: 'module', devDependencies: {xo: '*'}})),
      writeFile(path.join(workspace, 'xo.config.mjs'), 'export default [{rules: {"@stylistic/quotes": ["error", "single"]}}];\n'),
      writeFile(documentPath, originalText),
    ]);

    // Exercise both explicit --stdio and the default stdio transport.
    const child = spawn(process.execPath, [cli, ...(isSupportsConfiguration ? ['--stdio'] : [])], {
      cwd: workspace,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    const decoder = new TextDecoder();
    child.stderr.on('data', (chunk: Uint8Array) => {
      stderr += decoder.decode(chunk, {stream: true});
    });
    const connection = createProtocolConnection(child.stdout, child.stdin);
    t.after(() => {
      connection.dispose();
      child.kill();
    });
    let isEnabled = true;
    connection.onRequest('workspace/configuration', (parameters: {items: unknown[]}) => {
      t.assert.strictEqual(isSupportsConfiguration, true, 'Do not query unsupported client configuration');
      return parameters.items.map(() => ({format: {enable: true}, ...(!isEnabled && {enable: false})}));
    });
    connection.onNotification('window/showMessage', (parameters: {message: string}) => {
      t.assert.fail(parameters.message);
    });
    connection.listen();

    const initialized = await connection.sendRequest<InitializeResult>('initialize', {
      processId: process.pid,
      rootUri: pathToFileURL(workspace).href,
      capabilities: {workspace: {configuration: isSupportsConfiguration}},
      initializationOptions: {xo: {format: {enable: true}}},
    });
    t.assert.strictEqual(initialized.capabilities.documentFormattingProvider, true);
    await connection.sendNotification('initialized', {});

    const diagnosticsPromise = new Promise<PublishDiagnosticsParams>(resolve => {
      connection.onNotification('textDocument/publishDiagnostics', resolve);
    });
    await connection.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri, languageId: 'javascript', version: 1, text: originalText,
      },
    });
    const published = await diagnosticsPromise;
    const diagnostic = published.diagnostics.find(item => item.code === '@stylistic/quotes');
    t.assert.ok(diagnostic);
    t.assert.strictEqual(diagnostic.source, 'XO');

    const fixes = await connection.sendRequest<CodeAction[]>('textDocument/codeAction', {
      textDocument: {uri},
      range: diagnostic.range,
      context: {diagnostics: published.diagnostics, only: ['quickfix']},
    });
    t.assert.ok(fixes.some(action => action.edit && action.title.startsWith('Fix ')));

    const sourceActions = await connection.sendRequest<CodeAction[]>('textDocument/codeAction', {
      textDocument: {uri},
      range: diagnostic.range,
      context: {diagnostics: [], only: ['source.fixAll.xo']},
    });
    const fixAll = sourceActions.find(action => action.kind === 'source.fixAll.xo');
    t.assert.notStrictEqual(fixAll?.edit?.changes?.[uri]?.[0], undefined);

    const document = TextDocument.create(uri, 'javascript', 1, originalText);
    const edits = await connection.sendRequest<TextEdit[]>('textDocument/formatting', {
      textDocument: {uri}, options: {tabSize: 2, insertSpaces: true},
    });
    t.assert.strictEqual(TextDocument.applyEdits(document, edits), fixedText);

    const clearedPromise = new Promise<PublishDiagnosticsParams>(resolve => {
      connection.onNotification('textDocument/publishDiagnostics', resolve);
    });
    isEnabled = false;
    await connection.sendNotification('workspace/didChangeConfiguration', {
      settings: {xo: {enable: false}},
    });
    const cleared = await clearedPromise;
    t.assert.deepStrictEqual(cleared.diagnostics, []);
    const disabledEdits = await connection.sendRequest<TextEdit[]>('textDocument/formatting', {
      textDocument: {uri}, options: {tabSize: 2, insertSpaces: true},
    });
    t.assert.deepStrictEqual(disabledEdits, []);

    await connection.sendNotification('textDocument/didClose', {textDocument: {uri}});
    const closedEdits = await connection.sendRequest<TextEdit[]>('textDocument/formatting', {
      textDocument: {uri}, options: {tabSize: 2, insertSpaces: true},
    });
    t.assert.deepStrictEqual(closedEdits, []);

    await connection.sendRequest('shutdown');
    const exited = once(child, 'exit') as Promise<[number | undefined, NodeJS.Signals | undefined]>;
    await connection.sendNotification('exit');
    const [code, signal] = await exited;
    t.assert.strictEqual(code, 0);
    t.assert.strictEqual(signal, null);
    t.assert.strictEqual(stderr, '');
  });
}

/**
 * Protects the LSP lifecycle contract: an exit notification without a preceding
 * shutdown must terminate unsuccessfully, rather than leaving a server alive.
 */
void test('stdio CLI exits with status 1 when shutdown was omitted', {timeout: 10_000}, async (t: TestContext) => {
  const child = spawn(process.execPath, [cli], {stdio: ['pipe', 'pipe', 'pipe']});
  const connection = createProtocolConnection(child.stdout, child.stdin);
  t.after(() => {
    connection.dispose();
    child.kill();
  });
  connection.listen();
  await connection.sendRequest('initialize', {processId: process.pid, capabilities: {}});
  const exited = once(child, 'exit') as Promise<[number | undefined, NodeJS.Signals | undefined]>;
  await connection.sendNotification('exit');
  const [code] = await exited;
  t.assert.strictEqual(code, 1);
});

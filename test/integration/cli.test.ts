import process from 'node:process';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer, type AddressInfo, type Socket} from 'node:net';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test, type TestContext} from 'node:test';
import {
  createProtocolConnection,
  IPCMessageReader,
  IPCMessageWriter,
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
void test('compiled CLI exposes help/version and validates library arguments', (t: TestContext) => {
  const help = spawnSync(process.execPath, [cli, '--help'], {encoding: 'utf8', timeout: 10_000});
  t.assert.strictEqual(help.status, 0);
  t.assert.match(help.stdout, /Usage: xo-language-server/v);
  t.assert.strictEqual(help.stderr, '');

  const version = spawnSync(process.execPath, [cli, '--version'], {encoding: 'utf8', timeout: 10_000});
  t.assert.strictEqual(version.status, 0);
  t.assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/v);
  t.assert.strictEqual(version.stderr, '');

  const invalidCases = [
    {args: ['--unknown'], error: /Unknown option/v},
    {args: [], error: /Choose exactly one transport/v},
    {args: ['--stdio', '--node-ipc'], error: /Choose exactly one transport/v},
    {args: ['--socket=1234', '--socket=5678'], error: /Choose exactly one transport/v},
    {args: ['--socket'], error: /argument missing/v},
    {args: ['--socket=0'], error: /integer port/v},
    {args: ['--socket=65536'], error: /integer port/v},
    {args: ['--socket=1234junk'], error: /integer port/v},
    {args: ['--pipe='], error: /nonempty path/v},
    {args: ['--pipe=a=b'], error: /must use --pipe <path>/v},
    {args: ['--stdio', '--clientProcessId=1', '--clientProcessId=2'], error: /only be supplied once/v},
    {args: ['--stdio', '--clientProcessId=0'], error: /positive process ID/v},
    {args: ['--stdio', '--clientProcessId=12junk'], error: /positive process ID/v},
    {args: ['--node-ipc'], error: /parent process IPC channel/v},
  ];
  /* eslint-disable node-test/no-conditional-assertion -- Both fixed tables are nonempty and every row must be checked. */
  for (const {args, error} of invalidCases) {
    const invalid = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', timeout: 10_000});
    t.assert.strictEqual(invalid.status, 1, args.join(' '));
    t.assert.strictEqual(invalid.stdout, '');
    t.assert.match(invalid.stderr, error);
  }

  // Metadata must not import the library and start its client-process watchdog.
  for (const flag of ['--help', '--version']) {
    const metadata = spawnSync(process.execPath, [cli, flag, `--clientProcessId=${process.pid}`], {encoding: 'utf8', timeout: 10_000});
    t.assert.strictEqual(metadata.status, 0);
    t.assert.strictEqual(metadata.stderr, '');
  }
  /* eslint-enable node-test/no-conditional-assertion */
});

for (const transport of ['stdio-basic', 'stdio', 'node-ipc', 'socket', 'socket-equals', 'pipe', 'pipe-equals']) {
  const isSupportsConfiguration = transport !== 'stdio-basic';
  /**
   * Drives the compiled server through actual LSP messages against a temporary
   * project using real XO. Both client configuration modes must work without
   * VS Code defaults over every library transport, and source fix-all must not require
   * client diagnostics. The client declares literal code-action support because
   * the server returns edits directly instead of legacy executable commands.
   * Clients without workspace/configuration replace startup options through
   * notifications; capable clients keep using resource-scoped configuration.
   * Cleanup always terminates the process and removes the temporary workspace.
   */
  void test(`${transport} CLI lint/fix/format lifecycle (workspace/configuration=${isSupportsConfiguration})`, {timeout: 30_000}, async (t: TestContext) => {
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

    let args = [transport === 'stdio-basic' ? '--stdio' : `--${transport}`];
    let connected: Promise<Socket> | undefined;
    if (transport.startsWith('socket') || transport.startsWith('pipe')) {
      // The language client listens; the language server connects to it.
      const listener = createServer();
      t.after(() => {
        listener.close();
      });
      const pipePath = process.platform === 'win32'
        ? String.raw`\\.\pipe\xo-lsp-${path.basename(workspace)}`
        : path.join(workspace, 'lsp.sock');
      if (transport.startsWith('socket')) {
        listener.listen(0, '127.0.0.1');
      } else {
        listener.listen(pipePath);
      }

      try {
        await once(listener, 'listening');
      } catch (error) {
        // Restricted CI/sandboxes may forbid both TCP and Unix socket listeners.
        // Other failures still fail the test rather than hiding transport bugs.
        if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          t.skip('Environment does not permit socket listeners.');
          return;
        }

        throw error;
      }

      connected = once(listener, 'connection').then(([socket]) => socket as Socket);
      const option = transport.startsWith('socket') ? 'socket' : 'pipe';
      const value = option === 'socket' ? String((listener.address() as AddressInfo).port) : pipePath;
      args = transport.endsWith('-equals') ? [`--${option}=${value}`] : [`--${option}`, value];
    }

    args.push('--clientProcessId', String(process.pid));
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: workspace,
      stdio: ['pipe', 'pipe', 'pipe', ...(transport === 'node-ipc' ? ['ipc' as const] : [])],
    });
    t.after(() => {
      child.kill();
    });
    let stderr = '';
    const decoder = new TextDecoder();
    child.stderr!.on('data', (chunk: Uint8Array) => {
      stderr += decoder.decode(chunk, {stream: true});
    });
    const socket = connected ? await connected : undefined;
    t.after(() => {
      socket?.destroy();
    });
    const connection = socket
      ? createProtocolConnection(socket, socket)
      : (transport === 'node-ipc'
        ? createProtocolConnection(new IPCMessageReader(child), new IPCMessageWriter(child))
        : createProtocolConnection(child.stdout!, child.stdin!));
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
      capabilities: {
        workspace: {configuration: isSupportsConfiguration},
        textDocument: {
          codeAction: {codeActionLiteralSupport: {codeActionKind: {valueSet: ['quickfix', 'source.fixAll']}}},
        },
      },
      initializationOptions: {format: {enable: true}},
    });
    t.assert.strictEqual(initialized.capabilities.documentFormattingProvider, true);
    t.assert.deepStrictEqual(initialized.capabilities.codeActionProvider, {
      codeActionKinds: ['quickfix', 'source.fixAll', 'source.fixAll.xo'],
    });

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
    t.assert.ok(fixAll);
    t.assert.ok(fixAll.edit);
    t.assert.ok(fixAll.edit.changes);
    t.assert.ok(fixAll.edit.changes[uri]);
    t.assert.notStrictEqual(fixAll.edit.changes[uri][0], undefined);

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
    const disabledActions = await connection.sendRequest('textDocument/codeAction', {
      textDocument: {uri},
      range: diagnostic.range,
      context: {diagnostics: published.diagnostics, only: ['quickfix', 'source.fixAll.xo']},
    });
    t.assert.strictEqual(disabledActions, null);

    const restoredPromise = new Promise<PublishDiagnosticsParams>(resolve => {
      connection.onNotification('textDocument/publishDiagnostics', resolve);
    });
    isEnabled = true;
    await connection.sendNotification('workspace/didChangeConfiguration', {
      // Capable clients must ignore this conflicting notification value.
      settings: {xo: {enable: !isSupportsConfiguration, format: {enable: true}}},
    });
    const restored = await restoredPromise;
    t.assert.deepStrictEqual(restored.diagnostics, published.diagnostics);
    const restoredEdits = await connection.sendRequest<TextEdit[]>('textDocument/formatting', {
      textDocument: {uri}, options: {tabSize: 2, insertSpaces: true},
    });
    t.assert.deepStrictEqual(restoredEdits, edits);
    const restoredActions = await connection.sendRequest<CodeAction[]>('textDocument/codeAction', {
      textDocument: {uri},
      range: diagnostic.range,
      context: {diagnostics: restored.diagnostics, only: ['quickfix']},
    });
    t.assert.ok(restoredActions.some(action => action.edit && action.title.startsWith('Fix ')));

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
  const child = spawn(process.execPath, [cli, '--stdio'], {stdio: ['pipe', 'pipe', 'pipe']});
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

/**
 * Verifies that the library receives --clientProcessId unchanged and owns the
 * watchdog. The initialize request deliberately omits processId, so only the
 * command-line option can make the server exit when the watched process dies.
 * All subprocesses are terminated even if a request or assertion fails.
 */
void test('CLI delegates client-process monitoring to the library', {timeout: 10_000}, async (t: TestContext) => {
  const client = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
  t.after(() => {
    client.kill();
  });
  await once(client, 'spawn');
  const child = spawn(process.execPath, [cli, '--stdio', `--clientProcessId=${client.pid}`], {stdio: ['pipe', 'pipe', 'pipe']});
  const connection = createProtocolConnection(child.stdout, child.stdin);
  t.after(() => {
    connection.dispose();
    child.kill();
  });
  connection.listen();
  await connection.sendRequest('initialize', {capabilities: {}});
  const exited = once(child, 'exit') as Promise<[number | undefined, NodeJS.Signals | undefined]>;
  client.kill();
  const [code, signal] = await exited;
  t.assert.strictEqual(code, 1);
  t.assert.strictEqual(signal, null);
});

/**
 * Exercises the handshake over stdio, including messages before initialize and
 * between initialize and initialized. Request responses serve as ordering
 * barriers, proving that premature notifications have no outbound side effects
 * without relying on sleeps or editor-specific startup behavior.
 */
void test('stdio CLI rejects document work until initialized', {timeout: 10_000}, async (t: TestContext) => {
  const child = spawn(process.execPath, [cli, '--stdio'], {stdio: ['pipe', 'pipe', 'pipe']});
  const connection = createProtocolConnection(child.stdout, child.stdin);
  t.after(() => {
    connection.dispose();
    child.kill();
  });
  let diagnostics = 0;
  let configurationRequests = 0;
  connection.onNotification('textDocument/publishDiagnostics', () => {
    diagnostics++;
  });
  connection.onRequest('workspace/configuration', () => {
    configurationRequests++;
    return [];
  });
  connection.listen();
  const uri = 'file:///premature.js';

  // The two fixed phases must run serially: the first has no initialize request,
  // and the second has negotiated capabilities but no initialized notification.
  /* eslint-disable no-await-in-loop, node-test/no-conditional-assertion -- Both fixed handshake phases must execute in order. */
  for (const hasInitializeResponse of [false, true]) {
    if (hasInitializeResponse) {
      await connection.sendRequest('initialize', {
        processId: process.pid,
        rootUri: null,
        capabilities: {workspace: {configuration: true}},
      });
    }

    await connection.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri, languageId: 'javascript', version: 1, text: 'const x = 1;',
      },
    });
    await connection.sendNotification('workspace/didChangeConfiguration', {settings: {}});
    await connection.sendNotification('textDocument/didClose', {textDocument: {uri}});
    for (const method of ['textDocument/formatting', 'textDocument/rangeFormatting', 'textDocument/codeAction', 'textDocument/xo/allFixes']) {
      await t.assert.rejects(connection.sendRequest(method, {
        textDocument: {uri},
        options: {tabSize: 2, insertSpaces: true},
        range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}},
        context: {diagnostics: []},
      }), {code: -32_002});
    }

    t.assert.strictEqual(diagnostics, 0);
    t.assert.strictEqual(configurationRequests, 0);
  }
  /* eslint-enable no-await-in-loop, node-test/no-conditional-assertion */

  await connection.sendNotification('initialized', {});
  const edits = await connection.sendRequest('textDocument/formatting', {
    textDocument: {uri}, options: {tabSize: 2, insertSpaces: true},
  });
  t.assert.deepStrictEqual(edits, []);
  t.assert.strictEqual(diagnostics, 0);
  t.assert.strictEqual(configurationRequests, 0);
  await connection.sendRequest('shutdown');
  const exited = once(child, 'exit') as Promise<[number | undefined, NodeJS.Signals | undefined]>;
  await connection.sendNotification('exit');
  const [code] = await exited;
  t.assert.strictEqual(code, 0);
});

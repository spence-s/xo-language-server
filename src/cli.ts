#!/usr/bin/env node
import process from 'node:process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {findUpSync} from 'find-up';

/**
 * Provides metadata and validates the library's supported arguments without
 * rewriting process.argv or choosing a transport itself. The server is imported
 * only after validation because importing vscode-languageserver/node starts its
 * client-process watchdog, which must not keep help/version or errors alive.
 * Package discovery supports both native TypeScript and compiled ESM output.
 */
async function main(): Promise<void> {
  const {values, tokens} = parseArgs({
    options: {
      stdio: {type: 'boolean'},
      'node-ipc': {type: 'boolean'},
      socket: {type: 'string'},
      pipe: {type: 'string'},
      clientProcessId: {type: 'string'},
      help: {type: 'boolean', short: 'h'},
      version: {type: 'boolean', short: 'v'},
    },
    tokens: true,
  });

  if (values.help) {
    console.log(`Usage: xo-language-server <transport> [options]

The editor must send Language Server Protocol messages, not source text.
Choose exactly one transport:
  --stdio                 Use stdin/stdout.
  --node-ipc              Use the parent process IPC channel.
  --socket <port>         Connect to the client's TCP listener on 127.0.0.1.
  --pipe <path>           Connect to the client's named pipe or Unix socket.

Options:
  --clientProcessId <pid> Exit when the client process disappears.
  -h, --help             Show this help.
  -v, --version          Show the installed server version.

Value options also accept --option=value. No transport is selected by default.`);
    return;
  }

  if (values.version) {
    const packagePath = findUpSync('package.json', {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
    });
    if (packagePath === undefined) {
      throw new Error('Cannot find the language server package metadata.');
    }

    const {version} = JSON.parse(readFileSync(packagePath, 'utf8')) as {version: string};
    console.log(version);
    return;
  }

  // Count occurrences, not just distinct options: the library selects the first
  // transport, whereas parseArgs otherwise retains the last repeated value.
  const transports = tokens.filter(token => token.kind === 'option'
    && ['stdio', 'node-ipc', 'socket', 'pipe'].includes(token.name));
  if (transports.length !== 1) {
    throw new Error('Choose exactly one transport: --stdio, --node-ipc, --socket, or --pipe.');
  }

  if (values.socket !== undefined && (!/^\d+$/v.test(values.socket)
    || Number(values.socket) < 1 || Number(values.socket) > 65_535)) {
    throw new Error('--socket requires an integer port from 1 to 65535.');
  }

  if (values.pipe !== undefined && (values.pipe.length === 0 || values.pipe.includes('\0'))) {
    throw new Error('--pipe requires a nonempty path without null bytes.');
  }

  if (tokens.some(token => token.kind === 'option' && token.name === 'pipe' && token.inlineValue && token.value.includes('='))) {
    // The library splits inline values on '=', so this path needs the spaced form.
    throw new Error('Pipe paths containing = must use --pipe <path>, not --pipe=<path>.');
  }

  if (tokens.filter(token => token.kind === 'option' && token.name === 'clientProcessId').length > 1) {
    throw new Error('--clientProcessId may only be supplied once.');
  }

  if (values.clientProcessId !== undefined && (!/^\d+$/v.test(values.clientProcessId)
    || Number(values.clientProcessId) < 1 || Number(values.clientProcessId) > 2_147_483_647)) {
    throw new Error('--clientProcessId requires a positive process ID up to 2147483647.');
  }

  if (values['node-ipc'] && typeof process.send !== 'function') {
    throw new Error('--node-ipc requires a parent process IPC channel.');
  }

  const {default: Server} = await import('./server.ts');
  new Server().listen();
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

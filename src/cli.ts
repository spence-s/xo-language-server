#!/usr/bin/env node
import process from 'node:process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {findUpSync} from 'find-up';
import Server from './server.ts';

/**
 * Starts the editor-neutral stdio server, or handles CLI metadata without
 * opening an LSP connection. Only help/version write ordinary stdout; startup
 * failures go to stderr so they cannot corrupt the protocol stream. Package
 * discovery works for both native TypeScript source and compiled ESM output.
 */
function main(): void {
  const {values} = parseArgs({
    options: {
      stdio: {type: 'boolean'},
      help: {type: 'boolean', short: 'h'},
      version: {type: 'boolean', short: 'v'},
    },
  });

  if (values.help) {
    console.log(`Usage: xo-language-server [--stdio]

Runs the XO language server over stdin/stdout (the default transport).
The editor must send Language Server Protocol messages, not source text.

Options:
  --stdio        Use the stdio transport.
  -h, --help     Show this help.
  -v, --version  Show the installed server version.`);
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

  new Server().listen();
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

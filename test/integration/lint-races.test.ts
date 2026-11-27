import process from 'node:process';
import path from 'node:path';
import {after, test, type TestContext} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {
  Files,
  ResponseError,
  LSPErrorCodes,
  type CancellationToken,
} from 'vscode-languageserver/node';
import {URI} from 'vscode-uri';
import Server from '../../src/server.ts';
import getLintResults from '../../src/get-lint-results.ts';
import type {XoResult} from '../../src/types.ts';

process.argv.push('--stdio');
const sharedServer = new Server();

/**
 * Reuse one transport to avoid accumulating process-stream listeners across cases.
 */
after(async () => {
  await sharedServer.handleShutdown();
  sharedServer.connection.dispose();
});

const report: XoResult = {
  cwd: process.cwd(),
  results: [{
    filePath: '/example.js',
    messages: [{
      ruleId: 'test-rule', severity: 2, message: 'Bad call', line: 1, column: 1,
      fix: {range: [0, 3], text: 'good'},
      suggestions: [{desc: 'Use good', fix: {range: [0, 3], text: 'good'}}],
    }],
    suppressedMessages: [], usedDeprecatedRules: [],
    errorCount: 1, warningCount: 0, fatalErrorCount: 0, fixableErrorCount: 1, fixableWarningCount: 0,
  }],
  rulesMeta: {}, errorCount: 1, warningCount: 0, fixableErrorCount: 1, fixableWarningCount: 0,
};

/**
 * Keeps the real server queue, lint builder, and edit handlers while controlling
 * only external I/O. Each case gets fresh caches and a document map so
 * deferred operations cannot contaminate another race scenario.
 */
async function createServer(t: TestContext, hasConfigurationSupport = false) {
  const server = sharedServer;
  server.statusErrors.clear();
  server.cacheManager.configurationCache.clear();
  server.cacheManager.xoCache.clear();
  server.cacheManager.foldersCache.clear();
  server.cacheManager.documentFixCache.clear();
  server.cacheManager.documentSuggestionsCache.clear();
  server.cacheManager.documentDiagnosticsCache.clear();
  t.mock.method(server.logger, 'info', () => undefined);
  t.mock.method(server.logger, 'error', () => undefined);
  const logs = t.mock.method(server.logger, 'debug', () => undefined);
  await server.handleInitialize({processId: null, rootUri: null, capabilities: {workspace: {configuration: hasConfigurationSupport}}});
  server.handleInitialized();
  const uri = URI.file(path.join(process.cwd(), 'example.js')).toString();
  const document = TextDocument.create(uri, 'javascript', 1, 'abcdef');
  const documents = new Map([[document.uri, document]]);
  Object.defineProperty(documents, 'all', {value: documents.values.bind(documents)});
  Object.defineProperty(server, 'documents', {value: documents, configurable: true});
  server.cacheManager.configurationCache.set(document.uri, {enable: true, format: {enable: true}});
  const diagnostics = t.mock.method(server.connection, 'sendDiagnostics', async () => undefined);
  const notifications = t.mock.method(server.connection, 'sendNotification', async () => undefined);
  t.mock.method(server, 'getLintResults', async () => report);
  return {
    server, document, documents, diagnostics, logs, notifications,
  };
}

for (const supportsDocumentChanges of [true, false, undefined]) {
  for (const kind of ['quickfix', 'source.fixAll', 'source.fixAll.xo']) {
    /**
     * Negotiate at the response boundary so every action retains its exact edits,
     * while only capable clients receive the originating document version.
     */
    void test(`${kind} edit versioning with documentChanges=${supportsDocumentChanges}`, async (t: TestContext) => {
      const {server, document, diagnostics} = await createServer(t);
      TextDocument.update(document, [{text: 'abcdef'}], 7);
      await server.lintDocument(document);
      const diagnostic = diagnostics.mock.calls[0]!.arguments[0]!.diagnostics[0]!;
      const parameters = {
        textDocument: {uri: document.uri},
        range: diagnostic.range,
        context: {diagnostics: [diagnostic], only: [kind]},
      };
      const legacyActions = await server.handleCodeActionRequest(parameters);
      t.assert.ok(legacyActions);
      // Quick fixes include an auto-fix, a suggestion, and all three suppressions.
      t.assert.strictEqual(legacyActions.length, kind === 'quickfix' ? 5 : 1);
      const expectedActions = structuredClone(legacyActions);
      if (supportsDocumentChanges) {
        for (const action of expectedActions) {
          action.edit = {
            documentChanges: [{
              textDocument: {uri: document.uri, version: 7},
              edits: action.edit!.changes![document.uri]!,
            }],
          };
        }
      }

      server.initializeParams!.capabilities = {
        workspace: {workspaceEdit: supportsDocumentChanges === undefined ? {} : {documentChanges: supportsDocumentChanges}},
      };
      const actions = await server.handleCodeActionRequest(parameters);
      t.assert.deepStrictEqual(actions, expectedActions);
    });
  }
}

/**
 * The default lint path should publish diagnostics without making the edit queue wait for a timer.
 */
void test('document changes lint without scheduling a timer by default', async (t: TestContext) => {
  const {server, document, diagnostics} = await createServer(t);
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  const timer = t.mock.method(globalThis, 'setTimeout');

  server.handleDocumentsOnDidChangeContent({document});
  await finished;

  t.assert.strictEqual(diagnostics.mock.callCount(), 1);
  t.assert.strictEqual(timer.mock.callCount(), 0);
});

for (const scenario of ['close', 'reopen', 'configuration', 'late-failure']) {
  /**
   * Holds one lint across a lifecycle transition. Neither a successful obsolete
   * result nor obsolete error cleanup may restore caches or clear newer state.
   */
  void test(`background lint discards results after ${scenario}`, async (t: TestContext) => {
    const {server, document, documents, diagnostics, logs} = await createServer(t);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let isFirst = true;
    /**
     * Only the old lint is suspended; a relint must finish without another gate.
     */
    t.mock.method(server, 'getLintResults', async () => {
      if (isFirst) {
        isFirst = false;
        started.resolve();
        await release.promise;
        if (scenario === 'late-failure') {
          throw new Error('Obsolete lint failed');
        }
      }

      return report;
    });
    const finished = new Promise<void>(resolve => {
      server.queue.addEventListener('end', () => {
        resolve();
      }, {once: true});
    });
    server.handleDocumentsOnDidChangeContent({document});
    await started.promise;
    if (scenario === 'configuration') {
      await server.handleDidChangeConfiguration({settings: {}});
    } else {
      documents.delete(document.uri);
      await server.handleDocumentsOnDidClose({document});
      if (scenario === 'reopen') {
        const reopened = TextDocument.create(document.uri, 'javascript', 1, 'newer();');
        documents.set(document.uri, reopened);
        server.handleDocumentsOnDidChangeContent({document: reopened});
      }
    }

    release.resolve();
    await finished;

    const published = diagnostics.mock.calls.map(call => call.arguments[0]?.diagnostics.length);
    const expected = scenario === 'configuration' ? [1] : (scenario === 'reopen' ? [0, 1] : [0]);
    t.assert.deepStrictEqual(published, expected);
    t.assert.strictEqual(server.cacheManager.documentFixCache.has(document.uri), scenario === 'configuration' || scenario === 'reopen');
    t.assert.strictEqual(server.cacheManager.documentSuggestionsCache.has(document.uri), scenario === 'configuration' || scenario === 'reopen');
    t.assert.strictEqual(server.cacheManager.documentDiagnosticsCache.has(document.uri), scenario === 'configuration' || scenario === 'reopen');
    t.assert.ok(logs.mock.calls.some(call => String(call.arguments[0]).includes('Discarding obsolete lint result')));
  });
}

/**
 * A request can already be queued when a later didChange mutates the document.
 * Immediate invalidation must cover suggestions as well as ordinary fixes before
 * that request runs, rather than relying on the relint queued behind it.
 */
void test('queued quick fixes cannot consume edits invalidated by didChange', async (t: TestContext) => {
  const {server, document, diagnostics} = await createServer(t);
  await server.lintDocument(document);
  const diagnostic = diagnostics.mock.calls[0]!.arguments[0]!.diagnostics[0]!;
  const release = Promise.withResolvers<void>();
  server.queue.push(done => {
    void release.promise.then(() => done?.());
  });
  const actions = server.handleCodeActionRequest({
    textDocument: {uri: document.uri}, range: diagnostic.range,
    context: {diagnostics: [diagnostic], only: ['quickfix']},
  });
  TextDocument.update(document, [{text: '\nnewer();'}], 2);
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  server.handleDocumentsOnDidChangeContent({document});
  release.resolve();
  const result = await actions;
  await finished;

  t.assert.deepStrictEqual(result, []);
});

for (const request of ['formatting', 'source-fix-all', 'all-fixes']) {
  for (const change of ['edit', 'reopen', 'configuration']) {
    /**
     * Exercises the real overlapping-fix pass, not a mocked formatter. Results
     * must be withheld after any document or settings transition, including a
     * reopened document whose version number matches the original instance.
     */
    void test(`${request} rejects changes during XO fixing: ${change}`, async (t: TestContext) => {
      const {server, document, documents, logs} = await createServer(t);
      await server.lintDocument(document);
      server.cacheManager.documentFixCache.get(document.uri)!.set('overlap', {
        label: 'Overlap', documentVersion: 1, ruleId: 'test-rule', edit: {range: [2, 4], text: 'Y'},
      });
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      /**
       * Keeps XO pending while the server receives lifecycle notifications.
       */
      t.mock.method(server, 'getLintResults', async () => {
        started.resolve();
        await release.promise;
        return {...report, results: [{...report.results[0]!, output: 'XYef'}]};
      });
      const parameters = {textDocument: {uri: document.uri}, options: {tabSize: 2, insertSpaces: true}};
      const pending = request === 'formatting'
        ? server.handleDocumentFormattingRequest(parameters, {isCancellationRequested: false} as CancellationToken)
        : (request === 'source-fix-all'
          ? server.handleCodeActionRequest({...parameters, range: {start: {line: 0, character: 0}, end: {line: 0, character: 0}}, context: {diagnostics: [], only: ['source.fixAll.xo']}})
          : server.handleAllFixesRequest(parameters));
      // Attach rejection handling before triggering the transition.
      const settled = Promise.allSettled([pending]);
      await started.promise;
      if (change === 'edit') {
        TextDocument.update(document, [{text: '\nnewer();'}], 2);
        server.handleDocumentsOnDidChangeContent({document});
      } else if (change === 'reopen') {
        documents.delete(document.uri);
        await server.handleDocumentsOnDidClose({document});
        const reopened = TextDocument.create(document.uri, 'javascript', 1, 'newer();');
        documents.set(document.uri, reopened);
        server.handleDocumentsOnDidChangeContent({document: reopened});
      } else {
        await server.handleDidChangeConfiguration({settings: {}});
      }

      const finished = new Promise<void>(resolve => {
        server.queue.addEventListener('end', () => {
          resolve();
        }, {once: true});
      });
      release.resolve();
      const [result] = await settled;
      await finished;

      const errorCode = result.status === 'rejected' && result.reason instanceof ResponseError ? result.reason.code : undefined;
      t.assert.strictEqual(errorCode, request === 'formatting' ? LSPErrorCodes.ContentModified : undefined);
      t.assert.deepStrictEqual(
        result.status === 'fulfilled' ? result.value : undefined,
        request === 'formatting' ? undefined : (request === 'source-fix-all' ? [] : {edits: []}),
      );

      t.assert.ok(logs.mock.calls.some(call => String(call.arguments[0]).includes('Discarding obsolete')));
    });
  }
}

const fallbackStartupSettings = {
  enable: false, format: {enable: true}, path: 'startup-xo', options: {semicolon: false},
};
const fallbackDefaults = {enable: true, format: {enable: false}};

for (const {name, settings, expected, errorCount} of [
  {
    name: 'replace rather than merge', settings: {xo: {enable: true}}, expected: fallbackDefaults, errorCount: 0,
  },
  {
    name: 'replace module and rule options', settings: {xo: {enable: false, path: 'new-xo', options: {semicolon: true}}}, expected: {
      enable: false, format: {enable: false}, path: 'new-xo', options: {semicolon: true},
    }, errorCount: 0,
  },
  {
    name: 'reset with empty section', settings: {xo: {}}, expected: fallbackDefaults, errorCount: 0,
  },
  {
    name: 'reset with null section', settings: {xo: null}, expected: fallbackDefaults, errorCount: 0,
  },
  {
    name: 'retain settings without XO section', settings: {other: {enable: true}}, expected: fallbackStartupSettings, errorCount: 0,
  },
  {
    name: 'reject boolean section', settings: {xo: false}, expected: fallbackStartupSettings, errorCount: 1,
  },
  {
    name: 'reject string section', settings: {xo: 'invalid'}, expected: fallbackStartupSettings, errorCount: 1,
  },
  {
    name: 'reject numeric section', settings: {xo: 42}, expected: fallbackStartupSettings, errorCount: 1,
  },
  {
    name: 'reject array section', settings: {xo: []}, expected: fallbackStartupSettings, errorCount: 1,
  },
]) {
  /**
   * Drive notifications through the real settings cache and relint queue so
   * replacement, reset, and error handling also govern published diagnostics.
   */
  void test(`fallback configuration notifications ${name}`, async (t: TestContext) => {
    const {server, document, diagnostics} = await createServer(t);
    await server.handleInitialize({
      processId: null, rootUri: null, capabilities: {}, initializationOptions: fallbackStartupSettings,
    });
    server.cacheManager.configurationCache.clear();
    const configuration = t.mock.method(server.connection.workspace, 'getConfiguration', async () => ({}));
    const errors = t.mock.method(server.logger, 'error', () => undefined);
    t.assert.deepStrictEqual(await server.getDocumentConfig(document), fallbackStartupSettings);
    const finished = new Promise<void>(resolve => {
      server.queue.addEventListener('end', () => {
        resolve();
      }, {once: true});
    });
    await server.handleDidChangeConfiguration({settings});
    await finished;

    t.assert.deepStrictEqual(await server.getDocumentConfig(document), expected);
    t.assert.strictEqual(diagnostics.mock.calls.at(-1)!.arguments[0]!.diagnostics.length, expected.enable ? 1 : 0);
    t.assert.strictEqual(configuration.mock.callCount(), 0);
    t.assert.strictEqual(errors.mock.callCount(), errorCount);
    t.assert.deepStrictEqual(server.initializeParams!.initializationOptions, fallbackStartupSettings);
  });
}

/**
 * Replacing fallback settings while XO is pending must invalidate its entire
 * context, not just the settings cache, before the disabled relint runs.
 */
void test('fallback disable notification discards pending lint diagnostics and edits', {timeout: 5000}, async (t: TestContext) => {
  const {server, document, diagnostics, logs} = await createServer(t);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => {
    release.resolve();
  });
  t.mock.method(server, 'getLintResults', async () => {
    started.resolve();
    await release.promise;
    return report;
  });
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  server.handleDocumentsOnDidChangeContent({document});
  await started.promise;
  await server.handleDidChangeConfiguration({settings: {xo: {enable: false}}});
  release.resolve();
  await finished;

  t.assert.deepStrictEqual(diagnostics.mock.calls.map(call => call.arguments[0]!.diagnostics), [[]]);
  t.assert.strictEqual(server.cacheManager.documentFixCache.get(document.uri)?.size, 0);
  t.assert.strictEqual(server.cacheManager.documentSuggestionsCache.get(document.uri)?.size, 0);
  t.assert.deepStrictEqual(server.cacheManager.documentDiagnosticsCache.get(document.uri)?.diagnostics, []);
  const config = await server.getDocumentConfig(document);
  t.assert.strictEqual(config.enable, false);
  t.assert.ok(logs.mock.calls.some(call => String(call.arguments[0]).includes('Discarding obsolete lint result')));
});

/**
 * An older settings response must not overwrite a cache cleared and refilled by
 * a configuration notification while that response was pending.
 */
void test('configuration invalidation rejects pending settings cache fills', async (t: TestContext) => {
  const {server, document, logs} = await createServer(t, true);
  server.cacheManager.configurationCache.clear();
  const release = Promise.withResolvers<{path: string}>();
  let isFirst = true;
  /**
   * The notification's relint receives new settings without waiting for the old response.
   */
  t.mock.method(server.connection.workspace, 'getConfiguration', async () => {
    if (isFirst) {
      isFirst = false;
      return release.promise;
    }

    return {path: 'new-xo'};
  });
  const pending = server.getDocumentConfig(document);
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  await server.handleDidChangeConfiguration({settings: {}});
  await finished;
  release.resolve({path: 'old-xo'});
  await pending;

  t.assert.strictEqual(server.cacheManager.configurationCache.get(document.uri)?.path, 'new-xo');
  t.assert.ok(logs.mock.calls.some(call => String(call.arguments[0]).includes('Discarding obsolete configuration cache fill')));
});

/**
 * Module resolution also awaits I/O before caching. Invalidation during that
 * resolution must leave the obsolete module out of the next lint's cache.
 */
void test('configuration invalidation rejects pending XO module cache fills', async (t: TestContext) => {
  const {server, document, logs} = await createServer(t);
  t.mock.method(server, 'getDocumentFolder', async () => ({uri: URI.file(process.cwd()).toString()}));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  /**
   * Resolves a real installed XO module, but defers its path across invalidation.
   */
  t.mock.method(Files, 'resolve', async () => {
    started.resolve();
    await release.promise;
    return path.join(process.cwd(), 'node_modules/xo/dist/index.js');
  });
  const pending = server.resolveXo(document);
  await started.promise;
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  await server.handleDidChangeConfiguration({settings: {}});
  release.resolve();
  await pending;
  await finished;

  t.assert.strictEqual(server.cacheManager.xoCache.size, 0);
  t.assert.ok(logs.mock.calls.some(call => String(call.arguments[0]).includes('Discarding obsolete XO module cache fill')));
});

for (const request of ['quickfix', 'range-formatting', 'source-fix-all', 'all-fixes']) {
  for (const change of ['edit', 'reopen', 'configuration']) {
    /**
     * Incoming positions and document identity must survive time spent waiting
     * in the real queue, not just awaits inside the eventual request handler.
     */
    void test(`${request} withholds requests changed while queued: ${change}`, async (t: TestContext) => {
      const {server, document, documents, diagnostics, notifications} = await createServer(t);
      await server.lintDocument(document);
      const diagnostic = diagnostics.mock.calls[0]!.arguments[0]!.diagnostics[0]!;
      const formatting = t.mock.method(server, 'getDocumentFormatting');
      const release = Promise.withResolvers<void>();
      t.after(() => {
        release.resolve();
      });
      server.queue.push(done => {
        void release.promise.then(() => done?.());
      });
      const parameters = {textDocument: {uri: document.uri}, options: {tabSize: 2, insertSpaces: true}};
      const pending = request === 'range-formatting'
        ? server.handleDocumentFormattingRequest({...parameters, range: diagnostic.range}, {isCancellationRequested: false} as CancellationToken)
        : (request === 'all-fixes'
          ? server.handleAllFixesRequest(parameters)
          : server.handleCodeActionRequest({...parameters, range: diagnostic.range, context: {diagnostics: [diagnostic], only: [request === 'quickfix' ? 'quickfix' : 'source.fixAll.xo']}}));
      const settled = Promise.allSettled([pending]);
      const finished = new Promise<void>(resolve => {
        server.queue.addEventListener('end', () => {
          resolve();
        }, {once: true});
      });
      if (change === 'edit') {
        TextDocument.update(document, [{text: 'unrelated();\nabcdef'}], 2);
        server.handleDocumentsOnDidChangeContent({document});
      } else if (change === 'reopen') {
        documents.delete(document.uri);
        await server.handleDocumentsOnDidClose({document});
        const reopened = TextDocument.create(document.uri, 'javascript', 1, 'unrelated();\nabcdef');
        documents.set(document.uri, reopened);
        server.handleDocumentsOnDidChangeContent({document: reopened});
      } else {
        await server.handleDidChangeConfiguration({settings: {}});
      }

      release.resolve();
      const [result] = await settled;
      await finished;
      const errorCode = result.status === 'rejected' && result.reason instanceof ResponseError ? result.reason.code : undefined;
      t.assert.strictEqual(result.status, request === 'range-formatting' ? 'rejected' : 'fulfilled');
      t.assert.strictEqual(errorCode, request === 'range-formatting' ? LSPErrorCodes.ContentModified : undefined);
      t.assert.deepStrictEqual(
        result.status === 'fulfilled' ? result.value : undefined,
        request === 'range-formatting' ? undefined : (request === 'all-fixes' ? {edits: []} : []),
      );

      t.assert.strictEqual(formatting.mock.callCount(), 0);
      t.assert.strictEqual(notifications.mock.callCount(), 0);
    });
  }
}

for (const request of ['background', 'formatting', 'source-fix-all', 'all-fixes']) {
  for (const change of ['edit', 'close', 'reopen', 'configuration']) {
    for (const outcome of ['success', 'failure']) {
      /**
       * Keep the real lint boundary, including its success-status side effect.
       * An obsolete XO completion must neither clear nor replace project errors.
       */
      void test(`${request} ignores obsolete XO ${outcome} status after ${change}`, {timeout: 5000}, async (t: TestContext) => {
        const {server, document, documents, notifications} = await createServer(t);
        await server.lintDocument(document);
        server.cacheManager.documentFixCache.get(document.uri)!.set('overlap', {
          label: 'Overlap', documentVersion: 1, ruleId: 'test-rule', edit: {range: [2, 4], text: 'Y'},
        });
        t.mock.method(server, 'getLintResults', getLintResults.bind(server));
        const scopeUri = URI.file(process.cwd()).toString();
        server.cacheManager.foldersCache.set(path.dirname(document.uri), {uri: scopeUri});
        t.mock.method(server, 'getDocumentFolder', async () => ({uri: scopeUri}));
        let isEnable = true;
        t.mock.method(server, 'getDocumentConfig', async () => ({enable: isEnable, format: {enable: true}}));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        t.after(() => {
          release.resolve();
        });
        t.mock.method(server, 'resolveXo', async () => ({
          version: '5.0.0', xo: {
            /**
             * Suspend only the external XO call so real result and status guards run.
             */
            async lintText() {
              started.resolve();
              await release.promise;
              if (outcome === 'failure') {
                throw new Error('Obsolete XO failure');
              }

              return {...report, results: [{...report.results[0]!, output: 'XYef'}]};
            },
          },
        }));
        server.reportStatus(document.uri, new Error('Existing project error'));
        const parameters = {textDocument: {uri: document.uri}, options: {tabSize: 2, insertSpaces: true}};
        let pending: Promise<unknown>;
        switch (request) {
          case 'background': {
            server.handleDocumentsOnDidChangeContent({document});
            pending = Promise.resolve();

            break;
          }

          case 'formatting': {
            pending = server.handleDocumentFormattingRequest(parameters, {isCancellationRequested: false} as CancellationToken);

            break;
          }

          case 'source-fix-all': {
            pending = server.handleCodeActionRequest({...parameters, range: {start: {line: 0, character: 0}, end: {line: 0, character: 0}}, context: {diagnostics: [], only: ['source.fixAll.xo']}});

            break;
          }

          default: {
            pending = server.handleAllFixesRequest(parameters);
          }
        }

        const settled = Promise.allSettled([pending]);
        await started.promise;
        const finished = new Promise<void>(resolve => {
          server.queue.addEventListener('end', () => {
            resolve();
          }, {once: true});
        });
        // A replacement lint must not clear the error on behalf of obsolete work.
        isEnable = false;
        if (change === 'edit') {
          TextDocument.update(document, [{text: 'newer();'}], 2);
          server.handleDocumentsOnDidChangeContent({document});
        } else if (change === 'configuration') {
          await server.handleDidChangeConfiguration({settings: {}});
        } else {
          documents.delete(document.uri);
          await server.handleDocumentsOnDidClose({document});
          if (change === 'reopen') {
            const reopened = TextDocument.create(document.uri, 'javascript', 1, 'newer();');
            documents.set(document.uri, reopened);
            server.handleDocumentsOnDidChangeContent({document: reopened});
          }
        }

        release.resolve();
        await settled;
        await finished;
        t.assert.strictEqual(notifications.mock.callCount(), 1);
        t.assert.strictEqual(server.statusErrors.get(scopeUri), 'Existing project error');
      });
    }
  }
}

/**
 * A failed settings refresh must replace diagnostics already shown by the editor.
 */
void test('current background configuration failure clears published diagnostics', async (t: TestContext) => {
  const {server, document, diagnostics} = await createServer(t, true);
  await server.lintDocument(document);
  t.assert.strictEqual(diagnostics.mock.calls[0]?.arguments[0]?.diagnostics.length, 1);

  t.mock.method(server.connection.workspace, 'getConfiguration', async () => 'invalid settings');
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  await server.handleDidChangeConfiguration({settings: {}});
  await finished;

  t.assert.deepStrictEqual(diagnostics.mock.calls[1]?.arguments[0], {
    uri: document.uri,
    version: document.version,
    diagnostics: [],
  });
});

for (const request of ['background', 'formatting', 'quickfix']) {
  for (const change of ['edit', 'close', 'reopen', 'configuration']) {
    /**
     * Configuration failures happen before XO and must use the same originating
     * context as lint failures, including close/reopen with an identical version.
     */
    void test(`${request} ignores obsolete preparation failures after ${change}`, {timeout: 5000}, async (t: TestContext) => {
      const {server, document, documents, notifications} = await createServer(t);
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      t.after(() => {
        release.resolve();
      });
      let isFirst = true;
      t.mock.method(server, 'getDocumentConfig', async () => {
        if (isFirst) {
          isFirst = false;
          started.resolve();
          await release.promise;
          throw new Error('Obsolete configuration failure');
        }

        return {enable: false};
      });
      const parameters = {textDocument: {uri: document.uri}, options: {tabSize: 2, insertSpaces: true}};
      let pending: Promise<unknown>;
      if (request === 'background') {
        server.handleDocumentsOnDidChangeContent({document});
        pending = Promise.resolve();
      } else if (request === 'formatting') {
        pending = server.handleDocumentFormattingRequest(parameters, {isCancellationRequested: false} as CancellationToken);
      } else {
        pending = server.handleCodeActionRequest({...parameters, range: {start: {line: 0, character: 0}, end: {line: 0, character: 0}}, context: {diagnostics: []}});
      }

      const settled = Promise.allSettled([pending]);
      await started.promise;
      const finished = new Promise<void>(resolve => {
        server.queue.addEventListener('end', () => {
          resolve();
        }, {once: true});
      });
      if (change === 'edit') {
        TextDocument.update(document, [{text: 'newer();'}], 2);
        server.handleDocumentsOnDidChangeContent({document});
      } else if (change === 'configuration') {
        await server.handleDidChangeConfiguration({settings: {}});
      } else {
        documents.delete(document.uri);
        await server.handleDocumentsOnDidClose({document});
        if (change === 'reopen') {
          const reopened = TextDocument.create(document.uri, 'javascript', 1, 'newer();');
          documents.set(document.uri, reopened);
          server.handleDocumentsOnDidChangeContent({document: reopened});
        }
      }

      release.resolve();
      await settled;
      await finished;
      t.assert.strictEqual(notifications.mock.callCount(), 0);
      t.assert.strictEqual(server.statusErrors.size, 0);
    });
  }
}

/**
 * A revision captured only inside getLintResults would be too late: settings
 * can change while lintDocument's initial configuration lookup is pending.
 */
void test('XO status retains the revision from before lint preparation', {timeout: 5000}, async (t: TestContext) => {
  const {server, document, notifications} = await createServer(t);
  t.mock.method(server, 'getLintResults', getLintResults.bind(server));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => {
    release.resolve();
  });
  let isFirst = true;
  t.mock.method(server, 'getDocumentConfig', async () => {
    if (isFirst) {
      isFirst = false;
      started.resolve();
      await release.promise;
      return {enable: true};
    }

    return {enable: false};
  });
  const scopeUri = URI.file(process.cwd()).toString();
  server.cacheManager.foldersCache.set(path.dirname(document.uri), {uri: scopeUri});
  t.mock.method(server, 'getDocumentFolder', async () => ({uri: scopeUri}));
  const lintText = t.mock.fn(async () => report);
  t.mock.method(server, 'resolveXo', async () => ({version: '5.0.0', xo: {lintText}}));
  server.reportStatus(document.uri, new Error('Existing project error'));
  const pending = server.lintDocument(document);
  await started.promise;
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  await server.handleDidChangeConfiguration({settings: {}});
  await finished;
  release.resolve();
  await pending;

  t.assert.strictEqual(lintText.mock.callCount(), 1);
  t.assert.strictEqual(notifications.mock.callCount(), 1);
  t.assert.strictEqual(server.statusErrors.get(scopeUri), 'Existing project error');
});

/**
 * Diagnostic transport can remain pending while a newer operation reports an
 * error. Completing that transport must not publish the old failure afterward.
 */
void test('lint failure status cannot overtake newer state during diagnostic publication', {timeout: 5000}, async (t: TestContext) => {
  const {server, document} = await createServer(t);
  t.mock.method(server, 'getLintResults', async () => {
    throw new Error('Old failure');
  });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => {
    release.resolve();
  });
  t.mock.method(server.connection, 'sendDiagnostics', async () => {
    started.resolve();
    await release.promise;
  });
  const pending = server.lintDocument(document);
  await started.promise;
  t.mock.method(server, 'getDocumentConfig', async () => ({enable: false}));
  const finished = new Promise<void>(resolve => {
    server.queue.addEventListener('end', () => {
      resolve();
    }, {once: true});
  });
  await server.handleDidChangeConfiguration({settings: {}});
  server.reportStatus(document.uri, new Error('New failure'));
  release.resolve();
  await pending;
  await finished;

  t.assert.strictEqual(server.statusErrors.get(document.uri), 'New failure');
});

for (const outcome of ['moved', 'removed', 'changed-message']) {
  /**
   * A client may request actions after synchronization using diagnostics it has
   * not refreshed yet. Versioning the response cannot make those positions safe.
   */
  void test(`quick fixes reject stale client diagnostics after the problem is ${outcome}`, async (t: TestContext) => {
    const {server, document, diagnostics} = await createServer(t);
    await server.lintDocument(document);
    const diagnostic = diagnostics.mock.calls[0]!.arguments[0]!.diagnostics[0]!;
    const parameters = {
      textDocument: {uri: document.uri}, range: diagnostic.range,
      context: {diagnostics: [structuredClone(diagnostic)], only: ['quickfix']},
    };
    const initialActions = await server.handleCodeActionRequest(parameters);
    t.assert.strictEqual(initialActions?.length, 5);
    TextDocument.update(document, [{text: 'unrelated();\nabcdef'}], 2);
    const messages = outcome === 'removed'
      ? []
      : [{
        ...report.results[0]!.messages[0]!,
        line: outcome === 'moved' ? 2 : 1,
        message: outcome === 'changed-message' ? 'Different problem' : 'Bad call',
      }];
    t.mock.method(server, 'getLintResults', async () => ({
      ...report, results: [{...report.results[0]!, messages}],
    }));
    const finished = new Promise<void>(resolve => {
      server.queue.addEventListener('end', () => {
        resolve();
      }, {once: true});
    });
    server.handleDocumentsOnDidChangeContent({document});
    // This request is received at v2, not queued at v1 like the earlier race tests.
    const pending = server.handleCodeActionRequest(parameters);
    await finished;
    t.assert.deepStrictEqual(await pending, []);
    const currentDiagnostics = diagnostics.mock.calls.at(-1)!.arguments[0]!.diagnostics;
    const currentActions = await server.handleCodeActionRequest({
      ...parameters,
      context: {diagnostics: structuredClone(currentDiagnostics), only: ['quickfix']},
    });
    t.assert.strictEqual(currentActions?.length, messages.length * 5);
  });
}

/**
 * Suppressions must remain available even when a current diagnostic has no fix
 * or suggestion; edit caches alone cannot establish diagnostic freshness.
 */
void test('current unfixable diagnostics still offer suppression actions', async (t: TestContext) => {
  const {server, document, diagnostics} = await createServer(t);
  const {fix: _fix, suggestions: _suggestions, ...problem} = report.results[0]!.messages[0]!;
  t.mock.method(server, 'getLintResults', async () => ({
    ...report, results: [{...report.results[0]!, messages: [problem]}],
  }));
  await server.lintDocument(document);
  const diagnostic = diagnostics.mock.calls[0]!.arguments[0]!.diagnostics[0]!;
  const actions = await server.handleCodeActionRequest({
    textDocument: {uri: document.uri}, range: diagnostic.range,
    context: {diagnostics: [structuredClone(diagnostic)], only: ['quickfix']},
  });
  t.assert.strictEqual(actions?.length, 3);
  t.assert.ok(actions?.every(action => action.title.startsWith('Ignore Rule')));
});

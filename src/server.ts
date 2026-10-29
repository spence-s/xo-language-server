import * as process from 'node:process';
import * as path from 'node:path';
import {
  type CodeAction,
  type Diagnostic,
  createConnection,
  ProposedFeatures,
  TextDocuments,
  RequestType,
  TextDocumentSyncKind,
  ResponseError,
  LSPErrorCodes,
  ErrorCodes,
  CodeActionKind,
  type TextEdit,
  type Connection,
  type InitializeResult,
  type InitializeParams,
  type DocumentFormattingParams,
  type CancellationToken,
  type TextDocumentIdentifier,
  type DidChangeConfigurationParams,
  type TextDocumentChangeEvent,
  type DocumentRangeFormattingParams,
} from 'vscode-languageserver/node';
import {TextDocument} from 'vscode-languageserver-textdocument';
import autoBind from 'auto-bind';
import Queue from 'queue';
import type {
  ClientCapabilities,
  CodeActionParams,
  RemoteConsole,
  ServerCapabilities,
} from 'vscode-languageserver';
import getCodeactions from './get-code-actions.ts';
import getDocumentConfig from './get-document-config.ts';
import getDocumentFormatting from './get-document-formatting.ts';
import getDocumentFolder from './get-document-folder.ts';
import getLintResults from './get-lint-results.ts';
import {lintDocument, lintDocuments} from './lint-document.ts';
import {Logger} from './logger.ts';
import resolveXo from './resolve-xo.ts';
import {reportStatus} from './report-status.ts';
import type {
  XoConfig,
  DocumentFix,
  ResolvedXo,
  XoFix,
  Linter,
} from './types.ts';

class LintServer {
  readonly connection: Connection;
  readonly documents: TextDocuments<TextDocument>;
  readonly queue: Queue;
  logger: Logger;
  getCodeactions: typeof getCodeactions;
  getDocumentConfig: typeof getDocumentConfig;
  getDocumentFormatting: typeof getDocumentFormatting;
  getDocumentFolder: typeof getDocumentFolder;
  getLintResults: typeof getLintResults;
  lintDocument: typeof lintDocument;
  lintDocuments: typeof lintDocuments;
  resolveXo: typeof resolveXo;
  reportStatus: typeof reportStatus;
  /**
	* Maps document directory URIs to discovered XO package URIs, including misses.
	*/
  foldersCache: Map<string, {uri?: string}>;
  /**
	* A mapping of document uri strings to configuration options
	*/
  configurationCache: Map<string, XoConfig>;
  /**
	* A mapping of folderPaths to the resolved XO module and package version.
	*/
  xoCache: Map<string, ResolvedXo>;
  /**
	* A mapping of document uri strings to their last calculated fixes
	*/
  documentFixCache: Map<string, Map<string, XoFix>>;
  /**
	* A mapping of document uri strings to their last calculated suggestions
	*/
  documentSuggestionsCache: Map<string, Map<string, Linter.LintSuggestion[]>>;
  /**
   * Only diagnostics from the current lint context may authorize quick-fix edits.
   */
  documentDiagnosticsCache: Map<string, {
    document: TextDocument;
    version: number;
    revision: number;
    diagnostics: Diagnostic[];
  }>;

  /**
	* flag which helps gracefully stopping and shutting down
	*/
  hasReceivedShutdownRequest?: boolean;
  /**
   * Cache the initialization params so we can properly handle options throughout the program
   */
  initializeParams?: InitializeParams;

  /**
   * Clients without configuration requests replace these settings via notifications.
   */
  fallbackSettings: unknown;

  /**
   * Normal document work is permitted only after the client confirms that it
   * received the initialize response with the initialized notification.
   */
  isInitialized = false;

  /**
   * Pending configuration/module lookups must not repopulate caches after invalidation.
   * Track all of them with configuration revisions
   */
  configurationRevision = 0;

  readonly statusErrors = new Map<string, string>();

  /**
	 * Creates the LSP boundary and registers document, lifecycle, and edit handlers.
	 * The underlying language-server library selects the transport from process
	 * arguments so every caller uses the same stdio, IPC, socket, or pipe behavior.
	 */
  constructor() {
    this.getDocumentConfig = getDocumentConfig.bind(this);
    this.getDocumentFormatting = getDocumentFormatting.bind(this);
    this.getDocumentFolder = getDocumentFolder.bind(this);
    this.getLintResults = getLintResults.bind(this);
    this.getCodeactions = getCodeactions.bind(this);
    this.lintDocument = lintDocument.bind(this);
    this.lintDocuments = lintDocuments.bind(this);
    this.resolveXo = resolveXo.bind(this);
    this.reportStatus = reportStatus.bind(this);

    autoBind(this);

    this.connection = createConnection(ProposedFeatures.all);
    this.logger = new Logger(this.connection);
    this.documents = new TextDocuments(TextDocument);
    /**
		 * A message queue which allows for async cancellations and
		 * processing notifications and requests in order
		 */
    this.queue = new Queue({concurrency: 1, autostart: true});
    this.documents.onDidChangeContent(this.handleDocumentsOnDidChangeContent);
    this.documents.onDidClose(this.handleDocumentsOnDidClose);
    this.connection.onInitialize(this.handleInitialize);
    this.connection.onInitialized(this.handleInitialized);
    this.connection.onShutdown(this.handleShutdown);
    this.connection.onExit(this.exit);
    this.connection.onDidChangeConfiguration(this.handleDidChangeConfiguration);
    /**
		 * handle document formatting requests
		 * - the built in "allFixes" request does not depend on configuration
		 * - the formatting request requires user to enable xo as formatter
		 */
    this.connection.onRequest(
      new RequestType('textDocument/xo/allFixes').method,
      this.handleAllFixesRequest,
    );
    this.connection.onDocumentFormatting(this.handleDocumentFormattingRequest);
    this.connection.onDocumentRangeFormatting(this.handleDocumentFormattingRequest);
    this.connection.onCodeAction(this.handleCodeActionRequest);

    this.xoCache = new Map();
    this.configurationCache = new Map();
    this.foldersCache = new Map();
    this.documentFixCache = new Map();
    this.documentSuggestionsCache = new Map();
    this.documentDiagnosticsCache = new Map();
  }

  /**
	 * listen
	 *
	 * Start the language server connection and document event listeners. Startup
	 * logging waits for initialized because outbound notifications are restricted
	 * before the initialize request has completed.
	 */
  listen() {
    this.connection.listen();
    // Listen for text document create, change
    this.documents.listen(this.connection);
  }

  /**
	* check if document is open
	*/
  isDocumentOpen(document: TextDocument | TextDocumentIdentifier): boolean {
    return document.uri !== '' && this.documents.get(document.uri) !== undefined;
  }

  /**
   * A matching version alone is unsafe after close/reopen or settings changes.
   * Every queued edit request must retain all three parts of its lint context.
   */
  isDocumentCurrent(document: TextDocument | undefined, version: number | undefined, revision: number): boolean {
    return document !== undefined
      && this.documents.get(document.uri) === document
      && document.version === version
      && this.configurationRevision === revision;
  }

  /**
   * Advertises implemented features using the client's supported LSP shapes and
   * retains startup settings as the fallback for clients without configuration
   * requests, alongside initialization parameters for client-aware behavior. Static
   * registration does not require dynamicRegistration support. Code actions need
   * literal support because this server returns edits, not executable commands.
   * Workspace folders are not advertised because project discovery is per document.
   * Position encoding is omitted deliberately: LSP defaults to UTF-16, matching
   * TextDocument and the edits produced by this server, even for UTF-8 clients.
   */
  async handleInitialize(parameters: InitializeParams): Promise<InitializeResult> {
    const clientCapabilities: ClientCapabilities = parameters.capabilities;

    // base capabilities
    const capabilities: ServerCapabilities = {
      textDocumentSync: {
        openClose: true,
        change: TextDocumentSyncKind.Incremental,
      },
      documentFormattingProvider: true,
      documentRangeFormattingProvider: true,
      codeActionProvider: false,
    };

    if (clientCapabilities.textDocument?.codeAction?.codeActionLiteralSupport) {
      // valueSet is not a whitelist: clients must gracefully handle unknown kinds,
      // including the server-specific source.fixAll.xo subtype.
      capabilities.codeActionProvider = {
        codeActionKinds: [
          CodeActionKind.QuickFix,
          CodeActionKind.SourceFixAll,
          `${CodeActionKind.SourceFixAll}.xo`,
        ],
      };
    }

    this.initializeParams = parameters;
    this.fallbackSettings = parameters.initializationOptions;
    return {
      capabilities,
      serverInfo: {
        name: 'xo-language-server',
      },
    };
  }

  /**
   * Completes the client handshake without queueing work or replaying premature
   * notifications. An initialized notification before initialize cannot enable
   * document processing, and duplicates have no additional side effects.
   */
  handleInitialized() {
    if (this.initializeParams === undefined || this.isInitialized) {
      return;
    }

    this.isInitialized = true;
    this.logger.info(`XO Language Server Initialize with Node ${process.version}`);
  }

  /**
	 * Invalidates editor settings and resolved XO modules before relinting every
	 * open document. In particular, `xo.path` can select a different module, so
	 * retaining the old module cache across a settings notification is unsafe.
	 * Clients without configuration requests supply replacement XO settings here;
	 * malformed sections must not overwrite their last valid settings.
	 * Notifications received before the handshake completes have no side effects.
	 */
  async handleDidChangeConfiguration(parameters: DidChangeConfigurationParams) {
    // Drop premature notifications before configuration, queue, or protocol side effects.
    if (!this.isInitialized) {
      return;
    }

    if (!this.initializeParams?.capabilities.workspace?.configuration) {
      const settings = parameters.settings as unknown;
      if (settings !== null && typeof settings === 'object' && !Array.isArray(settings) && 'xo' in settings) {
        const section: unknown = settings.xo;
        if (section !== null && (typeof section !== 'object' || Array.isArray(section))) {
          this.logger.error(new TypeError('The xo configuration section must be an object.'));
        } else {
          this.fallbackSettings = section;
        }
      }
    }

    this.configurationRevision++;
    this.logger.debug(`Configuration changed: invalidating caches (revision ${this.configurationRevision})`);
    this.configurationCache.clear();
    this.xoCache.clear();
    this.documentFixCache.clear();
    this.documentSuggestionsCache.clear();
    this.documentDiagnosticsCache.clear();
    return this.lintDocuments(this.documents.all());
  }

  /**
	 * Preserves the existing optional textDocument/xo/allFixes extension.
	 * Requests share the lint queue so cached edits correspond to the latest
	 * processed document; standard source.fixAll.xo remains editor-independent.
	 * Premature requests fail before queueing rather than waiting for readiness.
	 * Receipt-time state prevents queued requests from targeting a newer document.
	 * Completed edits are withheld if synchronization or configuration changed.
	 */
  async handleAllFixesRequest(parameters: {
    textDocument: TextDocumentIdentifier;
  }): Promise<DocumentFix | void> {
    // Reject on receipt rather than allowing queued work to cross the handshake.
    if (!this.isInitialized) {
      throw new ResponseError(ErrorCodes.ServerNotInitialized, 'Waiting for initialized notification');
    }

    const document = this.documents.get(parameters.textDocument.uri);
    const version = document?.version;
    const revision = this.configurationRevision;

    return new Promise((resolve, reject) => {
      /**
       * Let the queue await this worker while the outer promise carries the response.
       */
      this.queue.push(async () => {
        try {
          if (!this.isDocumentCurrent(document, version, revision)) {
            resolve({edits: []});
            return;
          }

          const documentFix = await this.getDocumentFormatting(parameters.textDocument.uri, undefined, {document, version, revision});

          if (
            !this.isDocumentCurrent(document, version, revision)
            || (documentFix.edits.length > 0 && documentFix.documentVersion !== version)
          ) {
            this.logger.debug(`Discarding obsolete all-fixes response: ${parameters.textDocument.uri} v${version} revision ${revision}`);
            resolve({edits: []});
            return;
          }

          resolve(documentFix);
        } catch (error: unknown) {
          const failure = error instanceof Error ? error : new Error(String(error));
          if (
            this.isDocumentCurrent(document, version, revision)
            && !(failure instanceof ResponseError)
          ) {
            this.reportStatus(parameters.textDocument.uri, failure);
          }

          reject(failure);
        }
      });
    });
  }

  /**
	 * Serializes formatting behind pending lint work and checks the cached version.
	 * Closed documents and disabled formatters return an empty batch rather than
	 * leaving an editor waiting for a response. Requests before initialized fail
	 * immediately without querying configuration or entering the lint queue.
	 * Receipt-time instance and revision checks reject queued and in-flight races.
	 */
  async handleDocumentFormattingRequest(
    parameters: DocumentFormattingParams | DocumentRangeFormattingParams,
    token: CancellationToken,
  ): Promise<TextEdit[]> {
    // Reject on receipt rather than allowing queued work to cross the handshake.
    if (!this.isInitialized) {
      throw new ResponseError(ErrorCodes.ServerNotInitialized, 'Waiting for initialized notification');
    }

    const cachedTextDocument = this.documents.get(parameters.textDocument.uri);
    const version = cachedTextDocument?.version;
    const revision = this.configurationRevision;

    return new Promise((resolve, reject) => {
      /**
       * Keep request settlement separate from the queue’s promise-based completion.
       */
      this.queue.push(async () => {
        try {
          if (cachedTextDocument === undefined) {
            resolve([]);
            return;
          }

          if (token.isCancellationRequested) {
            reject(new ResponseError(LSPErrorCodes.RequestCancelled, 'Request was cancelled'));
            return;
          }

          if (!this.isDocumentCurrent(cachedTextDocument, version, revision)) {
            throw new ResponseError(LSPErrorCodes.ContentModified, 'Document or configuration changed while queued');
          }

          const config = await this.getDocumentConfig(parameters.textDocument);

          if (!config.format?.enable || !config.enable) {
            resolve([]);
            return;
          }

          const {edits, documentVersion} = await this.getDocumentFormatting(
            parameters.textDocument.uri,
            'range' in parameters ? parameters.range : undefined,
            {document: cachedTextDocument, version, revision},
          );

          if (
            documentVersion !== version
            || !this.isDocumentCurrent(cachedTextDocument, version, revision)
          ) {
            this.logger.debug(`Discarding obsolete formatting response: ${parameters.textDocument.uri} v${version} revision ${revision}`);
            throw new ResponseError(
              LSPErrorCodes.ContentModified,
              'Document version mismatch detected',
            );
          }

          resolve(edits);
        } catch (error: unknown) {
          const failure = error instanceof Error ? error : new Error(String(error));
          if (
            this.isDocumentCurrent(cachedTextDocument, version, revision)
            && !(failure instanceof ResponseError)
          ) {
            this.reportStatus(parameters.textDocument.uri, failure);
          }

          reject(failure);
        }
      });
    });
  }

  /**
	 * handleCodeActionRequest
	 *
	 * Handle LSP code action requests
	 * that happen at the time of an error/warning hover
	 * or code action menu request. The client handshake must be complete before
	 * configuration lookup or queueing, including actions that can run XO fixing.
	 * Capture state before queueing: incoming diagnostic positions belong to that
	 * document version, not whichever version exists when the handler executes.
	 * Version edits for capable clients so actions cannot silently target later
	 * document contents after this response has left the server.
	 */
  async handleCodeActionRequest(
    parameters: CodeActionParams,
    token?: CancellationToken,
  ): Promise<CodeAction[] | undefined> {
    // Reject on receipt rather than allowing queued work to cross the handshake.
    if (!this.isInitialized) {
      throw new ResponseError(ErrorCodes.ServerNotInitialized, 'Waiting for initialized notification');
    }

    const document = this.documents.get(parameters.textDocument.uri);
    const version = document?.version;
    const revision = this.configurationRevision;

    return new Promise<CodeAction[] | undefined>((resolve, reject) => {
      /**
       * Keep request settlement separate from the queue’s promise-based completion.
       */
      this.queue.push(async () => {
        try {
          const {context} = parameters;
          if (parameters.textDocument.uri === '') {
            resolve(undefined);
            return;
          }

          if (token?.isCancellationRequested) {
            reject(new ResponseError(LSPErrorCodes.RequestCancelled, 'Request got cancelled'));
            return;
          }

          if (!document) {
            resolve(undefined);
            return;
          }

          if (!this.isDocumentCurrent(document, version, revision)) {
            resolve([]);
            return;
          }

          const config = await this.getDocumentConfig(document);

          if (!config.enable) {
            resolve(undefined);
            return;
          }

          const codeActions: CodeAction[] = [];

          const isFixAll = context.only?.includes(CodeActionKind.SourceFixAll);
          const isFixAllXo = context.only?.includes(`${CodeActionKind.SourceFixAll}.xo`);
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          if (isFixAll || isFixAllXo) {
            const fixes = await this.getDocumentFormatting(parameters.textDocument.uri, undefined, {document, version, revision});
            if (fixes.documentVersion !== version) {
              this.logger.debug(`Discarding stale cached fixes: ${document.uri} v${version}, cached v${fixes.documentVersion}`);
              resolve([]);
              return;
            }

            const codeAction: CodeAction = {
              title: 'Fix all XO auto-fixable problems',
              kind: isFixAllXo ? `${CodeActionKind.SourceFixAll}.xo` : CodeActionKind.SourceFixAll,
              edit: {
                changes: {
                  [document.uri]: fixes.edits,
                },
              },
            };
            codeActions.push(codeAction);
          }

          if (!this.isDocumentCurrent(document, version, revision)) {
            this.logger.debug(`Discarding obsolete code actions: ${document.uri} v${version} revision ${revision}`);
            resolve([]);
            return;
          }

          const diagnostics = context.only === undefined || context.only.includes(CodeActionKind.QuickFix)
            ? context.diagnostics
            : [];

          resolve(this.getCodeactions(document, diagnostics, codeActions));
        } catch (error: unknown) {
          const failure = error instanceof Error ? error : new Error(String(error));
          if (
            this.isDocumentCurrent(document, version, revision)
            && !(failure instanceof ResponseError)
          ) {
            this.reportStatus(parameters.textDocument.uri, failure);
          }

          reject(failure);
        }
      });
    });
  }

  /**
	 * Handle documents.onDidChangeContent
	 * queues document content linting. Premature events are discarded before
	 * configuration lookup, not deferred for replay after initialized.
	 * Capture each notification and revision before queueing because synchronization
	 * mutates the live document even while an earlier queued lint is awaiting XO.
	 * @param event - The document change event whose current contents should be linted.
	 */
  handleDocumentsOnDidChangeContent(event: TextDocumentChangeEvent<TextDocument>) {
    // Drop premature notifications before configuration, queue, or protocol side effects.
    if (!this.isInitialized) {
      return;
    }

    const openDocument = event.document;
    const revision = this.configurationRevision;
    // Requests already queued ahead of this relint must not consume old offsets.
    this.documentFixCache.delete(openDocument.uri);
    this.documentSuggestionsCache.delete(openDocument.uri);
    this.documentDiagnosticsCache.delete(openDocument.uri);
    this.logger.debug(`Document changed: invalidated edits for ${openDocument.uri} v${openDocument.version}`);
    // Keep the notification's text and version together throughout asynchronous linting.
    const documentSnapshot = TextDocument.create(openDocument.uri, openDocument.languageId, openDocument.version, openDocument.getText());

    /**
     * Let the queue wait for lint preparation and execution before starting more work.
     */
    this.queue.push(async () => {
      try {
        if (this.documents.get(documentSnapshot.uri) !== openDocument || documentSnapshot.version !== openDocument.version || this.configurationRevision !== revision) {
          this.logger.debug(`Skipping obsolete queued lint: ${documentSnapshot.uri} v${documentSnapshot.version}`);
          return;
        }

        if (documentSnapshot.uri.includes('node_modules')) {
          this.logger.info('skipping node_modules file');
          return;
        }

        const config = await this.getDocumentConfig(documentSnapshot);
        const {default: debounce} = await import('p-debounce');

        const debouncedFunc = debounce(this.lintDocument, config.debounce ?? 0).bind(this);
        await debouncedFunc(documentSnapshot, openDocument, revision);
      } catch (error: unknown) {
        if (this.documents.get(documentSnapshot.uri) === openDocument && openDocument.version === documentSnapshot.version && this.configurationRevision === revision) {
          this.reportStatus(documentSnapshot.uri, error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }

  /**
	 * Handle documents.onDidClose
	 * Clears the diagnostics when document is closed and
	 * cleans up cached folders that no longer have open documents. Before the
	 * handshake completes, close events must not publish even empty diagnostics.
	 */
  async handleDocumentsOnDidClose(event: TextDocumentChangeEvent<TextDocument>): Promise<void> {
    // Drop premature notifications before configuration, queue, or protocol side effects.
    if (!this.isInitialized) {
      return;
    }

    const folders = new Set(
      [...this.documents.all()].map(document => path.dirname(document.uri)),
    );

    this.logger.debug(`Document closed: invalidated edits for ${event.document.uri}`);
    this.documentFixCache.delete(event.document.uri);
    this.documentSuggestionsCache.delete(event.document.uri);
    this.documentDiagnosticsCache.delete(event.document.uri);
    for (const folder of this.foldersCache.keys()) {
      if (folders.has(folder)) {
        continue;
      }

      this.foldersCache.delete(folder);
      this.xoCache.delete(folder);
      this.configurationCache.delete(folder);
    }

    await this.connection?.sendDiagnostics({
      uri: event.document.uri,
      diagnostics: [],
    });
  }

  /**
	 * Acknowledges the LSP shutdown request without waiting for queued lint work.
	 * The language client allows only two seconds for shutdown, while a valid XO
	 * lint can take longer; queued diagnostics are disposable because the client
	 * clears them and reopens documents after the replacement server starts.
	 */
  async handleShutdown() {
    this.logger.info('XO Server received shutdown request');
    this.hasReceivedShutdownRequest = true;
    this.queue.end();
  }

  /**
	 * exit
	 *
	 * Handle server exit notification according to LSP spec
	 * https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#exit
	 */
  async exit() {
    if (this.hasReceivedShutdownRequest) {
      this.logger.info('XO Server exiting');
      // eslint-disable-next-line unicorn/no-process-exit
      process.exit(0);
    } else {
      this.logger.info('XO Server exiting with error');
      // LSP requires a nonzero status when exit arrives without shutdown.
      // eslint-disable-next-line unicorn/no-process-exit
      process.exit(1);
    }
  }
}

export default LintServer;

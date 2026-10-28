import {DiagnosticSeverity, type Diagnostic} from 'vscode-languageserver/node';
import getRuleUrl from 'eslint-rule-docs';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import * as utils from './utils.ts';
import type LintServer from './server.ts';
import type {XoFix, Linter} from './types.ts';

/**
 * Keeps diagnostics and edits local until the document instance, version, and
 * settings are rechecked, so obsolete work cannot restore invalidated state.
 * The revision follows preparation and debounce delays as well as XO execution.
 */
export async function lintDocument(
  this: LintServer,
  document: TextDocument,
  openDocument = this.documents.get(document.uri),
  revision = this.configurationRevision,
): Promise<void> {
  const {uri, version} = document;
  if (openDocument === undefined || this.documents.get(uri) !== openDocument || openDocument.version !== version || this.configurationRevision !== revision) {
    this.logger.debug(`Skipping obsolete lint: ${uri} v${version}`);
    return;
  }

  this.documentFixCache.delete(uri);
  this.documentSuggestionsCache.delete(uri);
  this.documentDiagnosticsCache.delete(uri);
  this.logger.debug(`Lint started: ${uri} v${version} revision ${revision}`);
  let diagnostics: Diagnostic[] = [];
  let failure: Error | undefined;
  const fixes = new Map<string, XoFix>();
  const suggestions = new Map<string, Linter.LintSuggestion[]>();

  try {
    const {overrideSeverity, enable} = await this.getDocumentConfig(document);

    if (enable) {
      const {results, rulesMeta} = await this.getLintResults(document, {context: {document: openDocument, version, revision}});
      diagnostics = (results[0]?.messages ?? []).map(problem => {
        const diagnostic = utils.makeDiagnostic(problem);

        if (overrideSeverity !== undefined) {
          const mapSeverity = {
            off: diagnostic.severity ?? DiagnosticSeverity.Error,
            info: DiagnosticSeverity.Information,
            warn: DiagnosticSeverity.Warning,
            error: DiagnosticSeverity.Error,
          };
          diagnostic.severity = mapSeverity[overrideSeverity];
        }

        const ruleMeta = typeof diagnostic.code === 'string' ? rulesMeta[diagnostic.code] : undefined;
        if (ruleMeta?.docs?.url === undefined) {
          try {
            const href = getRuleUrl(diagnostic.code?.toString())?.url;
            if (typeof href === 'string') {
              diagnostic.codeDescription = {href};
            }
          } catch {}
        } else {
          diagnostic.codeDescription = {href: ruleMeta.docs.url};
        }

        /**
			 * record a code action for applying fixes
			 */
        if (problem.fix !== undefined && problem.ruleId !== null && problem.ruleId !== '') {
          fixes.set(utils.computeKey(diagnostic), {
            label: `Fix this ${problem.ruleId} problem`,
            documentVersion: document.version,
            ruleId: problem.ruleId,
            edit: problem.fix,
          });
        }

        // cache any suggestions for quick fix code actions
        if (problem.suggestions !== undefined && problem.suggestions.length > 0) {
          suggestions.set(utils.computeKey(diagnostic), problem.suggestions);
        }

        return diagnostic;
      });
    }
  } catch (error: unknown) {
    diagnostics = [];
    fixes.clear();
    suggestions.clear();
    failure = error instanceof Error ? error : new Error(String(error));
  }

  // Synchronization and configuration notifications run outside the lint queue.
  if (this.documents.get(uri) !== openDocument || openDocument.version !== version || this.configurationRevision !== revision) {
    this.logger.debug(`Discarding obsolete lint result: ${uri} v${version} revision ${revision}`);
    return;
  }

  this.documentFixCache.set(uri, fixes);
  this.documentSuggestionsCache.set(uri, suggestions);
  this.documentDiagnosticsCache.set(uri, {
    document: openDocument, version, revision, diagnostics,
  });
  if (failure !== undefined) {
    this.reportStatus(uri, failure);
  }

  await this.connection.sendDiagnostics({uri, version, diagnostics});

  this.logger.debug(`Lint published: ${uri} v${version}, ${diagnostics.length} diagnostics, ${fixes.size} fixes, ${suggestions.size} suggestion groups`);
}

/**
 * Routes bulk relinting through the server's change handler so configuration
 * changes use the same snapshot and queue handling as document notifications.
 */
export async function lintDocuments(this: LintServer, documents: TextDocument[]): Promise<void> {
  for (const document of documents) {
    this.handleDocumentsOnDidChangeContent({document});
  }
}

import {DiagnosticSeverity} from 'vscode-languageserver/node';
import getRuleUrl from 'eslint-rule-docs';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import * as utils from './utils.ts';
import type LintServer from './server.ts';

/**
 * Lints the document supplied by the server handler and replaces its diagnostics and cached code
 * actions as one logical operation. Caches are invalidated before XO runs so a
 * failed configuration reload cannot leave fixes from the previous rule set.
 * The server handler owns initialization checks and document snapshots.
 * Failures also clear diagnostics rather than presenting stale results as if
 * they came from the new configuration.
 */
export async function lintDocument(this: LintServer, document: TextDocument): Promise<void> {
  try {
    const {overrideSeverity, enable} = await this.getDocumentConfig(document);

    // Clean previously computed code actions before loading the potentially changed config.
    this.documentFixCache.delete(document.uri);
    this.documentSuggestionsCache.delete(document.uri);

    if (!enable) {
      await this.connection.sendDiagnostics({
        uri: document.uri,
        version: document.version,
        diagnostics: [],
      });
      return;
    }

    const {results, rulesMeta} = await this.getLintResults(document);
    const messages = results[0]?.messages;

    if (messages === undefined) {
      await this.connection.sendDiagnostics({
        uri: document.uri,
        version: document.version,
        diagnostics: [],
      });
      return;
    }

    const diagnostics = messages.map(problem => {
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
        const {uri} = document;

        let edits = this.documentFixCache.get(uri);

        if (!edits) {
          edits = new Map();
          this.documentFixCache.set(uri, edits);
        }

        edits.set(utils.computeKey(diagnostic), {
          label: `Fix this ${problem.ruleId} problem`,
          documentVersion: document.version,
          ruleId: problem.ruleId,
          edit: problem.fix,
        });
      }

      // cache any suggestions for quick fix code actions
      if (problem.suggestions !== undefined && problem.suggestions.length > 0) {
        const {uri} = document;

        let edits = this.documentSuggestionsCache.get(uri);

        if (!edits) {
          edits = new Map();
          this.documentSuggestionsCache.set(uri, edits);
        }

        edits.set(utils.computeKey(diagnostic), problem.suggestions);
      }

      return diagnostic;
    });

    await this.connection.sendDiagnostics({
      uri: document.uri,
      version: document.version,
      diagnostics,
    });
  } catch (error: unknown) {
    this.documentFixCache.delete(document.uri);
    this.documentSuggestionsCache.delete(document.uri);
    await this.connection.sendDiagnostics({
      uri: document.uri,
      version: document.version,
      diagnostics: [],
    });

    this.reportStatus(document.uri, error instanceof Error ? error : new Error(String(error)));
  }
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

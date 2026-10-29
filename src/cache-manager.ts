import type {TextDocument} from 'vscode-languageserver-textdocument';
import type {Diagnostic} from 'vscode-languageserver';
import type {
  XoConfig,
  ResolvedXo,
  XoFix,
  Linter,
} from './types.ts';
import type {Logger} from './logger.ts';

export class CacheManager {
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
   * Pending lookups use this revision to avoid restoring invalidated settings.
   */
  configurationRevision = 0;

  logger: Logger;

  /**
   * Each server owns independent cache maps for its lifetime.
   */
  constructor(logger: Logger) {
    this.logger = logger;
    this.xoCache = new Map();
    this.configurationCache = new Map();
    this.foldersCache = new Map();
    this.documentFixCache = new Map();
    this.documentSuggestionsCache = new Map();
    this.documentDiagnosticsCache = new Map();
  }

  /**
   * Full cleanup retains map identities and does not advance the settings revision.
   */
  clearAllCaches() {
    this.logger.debug('clearing all caches');
    this.configurationCache.clear();
    this.xoCache.clear();
    this.foldersCache.clear();
    this.documentFixCache.clear();
    this.documentSuggestionsCache.clear();
    this.documentDiagnosticsCache.clear();
  }

  /**
   * Settings changes invalidate lint state but retain package discovery results.
   */
  clearConfigurationCaches() {
    this.logger.debug(`Configuration changed: invalidating caches (revision ${this.configurationRevision})`);
    this.configurationCache.clear();
    this.xoCache.clear();
    this.documentFixCache.clear();
    this.documentSuggestionsCache.clear();
    this.documentDiagnosticsCache.clear();
  }

  /**
   * Separate revision advancement preserves the server's invalidate/log/clear order.
   */
  incrementConfigurationRevision() {
    this.logger.debug('Increasing configurationRevision');
    this.configurationRevision++;
  }

  /**
   * Document edits invalidate offsets, not configuration or package discovery.
   */
  deleteUriCaches(uri: string) {
    this.logger.debug('Deleting URI caches');
    this.documentFixCache.delete(uri);
    this.documentSuggestionsCache.delete(uri);
    this.documentDiagnosticsCache.delete(uri);
  }
}

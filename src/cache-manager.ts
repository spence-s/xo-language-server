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
    function createLoggingMap<K, V>(name: string): Map<K, V> {
      const targetMap = new Map<K, V>();

      return new Proxy(targetMap, {
        get(target, prop, receiver: unknown) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          const value = Reflect.get(target, prop, receiver);

          // Intercept and wrap method calls
          if (typeof value === 'function') {
            return function (this: unknown, ...args: unknown[]) {
              // logger.debug(`Map ${name}: .${String(prop)}()
              //   Arguments: ${JSON.stringify(args)}`);

              // Execute the original method bound to the target Map
              // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
              return value.apply(target, args);
            };
          }

          // Return standard properties (like .size) without logging
          // eslint-disable-next-line @typescript-eslint/no-unsafe-return
          return value;
        },
      });
    }

    this.logger = logger;
    this.xoCache = createLoggingMap('xoCache');
    this.configurationCache = createLoggingMap('configurationCache');
    this.foldersCache = createLoggingMap('foldersCache');
    this.documentFixCache = createLoggingMap('documentFixCache');
    this.documentSuggestionsCache = createLoggingMap('documentSuggestionsCache');
    this.documentDiagnosticsCache = createLoggingMap('documentDiagnosticsCache');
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
    this.logger.debug(`Deleting URI caches: ${uri}`);
    this.documentFixCache.delete(uri);
    this.documentSuggestionsCache.delete(uri);
    this.documentDiagnosticsCache.delete(uri);
  }
}

import {inspect} from 'node:util';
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

  logger: Logger | undefined;

  /**
   * Cache tracing is opt-in so ordinary lookups don't go through a proxy.
   */
  constructor(logger?: Logger, shouldLogAccess = false) {
    /**
     * Keep the access trace available for debugging without wrapping normal maps.
     */
    function createCache<K, V>(name: string): Map<K, V> {
      const targetMap = new Map<K, V>();
      if (!shouldLogAccess || !logger) {
        return targetMap;
      }

      return new Proxy(targetMap, {
        /**
         * Map methods and accessors need the underlying map as their receiver.
         */
        get(target, prop) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          const value = Reflect.get(target, prop);

          if (typeof value === 'function') {
            /**
             * Inspect arguments so circular values don't interrupt cache operations.
             */
            return (...args: unknown[]) => {
              logger.debug(`Map ${name}: .${String(prop)}(${inspect(args)})`);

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
    this.xoCache = createCache('xoCache');
    this.configurationCache = createCache('configurationCache');
    this.foldersCache = createCache('foldersCache');
    this.documentFixCache = createCache('documentFixCache');
    this.documentSuggestionsCache = createCache('documentSuggestionsCache');
    this.documentDiagnosticsCache = createCache('documentDiagnosticsCache');
  }

  /**
   * Full cleanup retains map identities and does not advance the settings revision.
   */
  clearAllCaches() {
    this.logger?.debug('clearing all caches');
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
    this.logger?.debug(`Configuration changed: invalidating caches (revision ${this.configurationRevision})`);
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
    this.logger?.debug('Increasing configurationRevision');
    this.configurationRevision++;
  }

  /**
   * Document edits invalidate offsets, not configuration or package discovery.
   */
  deleteUriCaches(uri: string) {
    this.documentFixCache.delete(uri);
    this.documentSuggestionsCache.delete(uri);
    this.documentDiagnosticsCache.delete(uri);
  }
}

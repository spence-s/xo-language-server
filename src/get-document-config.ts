import type {TextDocumentIdentifier} from 'vscode-languageserver';
import type {XoConfig} from './types.ts';
import type LintServer from './server.ts';

/**
 * Resolves and caches editor settings for a document without relying on a
 * particular editor's extension manifest. Configuration-capable clients can
 * return per-resource settings; other clients use initialization/notification
 * settings retained separately from the original initialization parameters.
 * Missing or null sections use defaults, while explicit false values
 * continue to disable linting or formatting. Formatting remains opt-in. Pending
 * lookups cannot refill caches invalidated by a newer configuration revision.
 */
async function getDocumentConfig(
  this: LintServer,
  document: TextDocumentIdentifier,
): Promise<XoConfig> {
  const revision = this.cacheManager.configurationRevision;
  const cached = this.cacheManager.configurationCache.get(document.uri);
  if (cached) {
    return cached;
  }

  const supportsConfiguration = this.initializeParams?.capabilities.workspace?.configuration;

  const response: unknown = supportsConfiguration
    ? await this.connection.workspace.getConfiguration({
      scopeUri: document.uri,
      section: 'xo',
    })
    : this.fallbackSettings;

  if (response !== undefined && response !== null
    && (typeof response !== 'object' || Array.isArray(response))) {
    throw new TypeError('The xo configuration section must be an object.');
  }

  const settings = (response ?? {}) as XoConfig;
  const config: XoConfig = {
    ...settings,
    enable: settings.enable ?? true,
    format: {enable: settings.format?.enable ?? false},
  };
  // A notification may have invalidated this lookup while it was awaiting I/O.
  if (revision === this.cacheManager.configurationRevision) {
    this.cacheManager.configurationCache.set(document.uri, config);
  } else {
    this.logger.debug(`Discarding obsolete configuration cache fill: ${document.uri} revision ${revision}`);
  }

  return config;
}

export default getDocumentConfig;

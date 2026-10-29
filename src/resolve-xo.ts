import path from 'node:path';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import {resolveXoLocation} from './resolve-xo-location.ts';
import type {ResolvedXo, Xo} from './types.ts';
import {uriToPath} from './utils.ts';
import type LintServer from './server.ts';

/**
 * Returns the cached XO module and package version for a document, or resolves
 * both from the workspace when needed. The version travels with the module so
 * downstream lint routing can preserve legacy defaults while enabling XO 5's
 * broader file support. Custom entry paths use their nearest `xo` package
 * manifest; paths without one deliberately receive an unknown version. Pending
 * resolutions cannot refill caches invalidated by newer configuration settings.
 */
async function resolveXo(this: LintServer, document: TextDocument): Promise<ResolvedXo> {
  const revision = this.cacheManager.configurationRevision;
  const [{uri: folderUri = ''} = {}, config] = await Promise.all([
    this.getDocumentFolder(document),
    this.getDocumentConfig(document),
  ]);
  const customPath = config.path ?? '';

  const xoCacheKey = path.dirname(document.uri);

  const cachedXo = this.cacheManager.xoCache.get(xoCacheKey);

  if (typeof cachedXo?.xo.lintText === 'function') {
    return cachedXo;
  }

  const folderPath = uriToPath(folderUri);
  const {xoUri, version} = await resolveXoLocation(
    folderPath,
    customPath,
    this.connection.tracer.log.bind(this.connection.tracer),
  );
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const {default: xo} = await import(xoUri) as {default: Xo};

  if (typeof xo?.lintText !== 'function') {
    throw new TypeError('The XO library doesn\'t export a lintText method.');
  }

  this.logger.info(
    `XO Library ${version} Loaded\nResolved in Workspace ${folderPath}\nCached for Folder ${uriToPath(xoCacheKey)}`,
  );

  const resolvedXo = {xo, version};
  // A notification may have invalidated this lookup while it was awaiting I/O.
  if (revision === this.cacheManager.configurationRevision) {
    this.cacheManager.xoCache.set(xoCacheKey, resolvedXo);
  } else {
    this.logger.debug(`Discarding obsolete XO module cache fill: ${document.uri} revision ${revision}`);
  }

  return resolvedXo;
}

export default resolveXo;

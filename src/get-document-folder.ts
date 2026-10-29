import path from 'node:path';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import {findXoRoot, pathToUri, uriToPath} from './utils.ts';
import type LintServer from './server.ts';

/**
 * Finds the owning package declaring XO, starting at the document directory.
 * The directory-to-package mapping is cached for repeated lint passes and
 * supports nested packages without requiring an editor-specific workspace API.
 * An empty result represents a file outside any discoverable XO project.
 */
async function getDocumentFolder(this: LintServer, document: TextDocument) {
  const documentDirUri = path.dirname(document.uri);
  // check for cached folder
  if (this.cacheManager.foldersCache.has(documentDirUri)) {
    return this.cacheManager.foldersCache.get(documentDirUri);
  }

  const documentPath = uriToPath(document.uri);
  const documentDir = path.dirname(documentPath);
  const {pkgPath} = await findXoRoot(documentDir);

  const folder = pkgPath !== undefined && pkgPath !== ''
    ? {uri: pathToUri(path.dirname(pkgPath))}
    : {};
  this.cacheManager.foldersCache.set(documentDirUri, folder);
  return folder;
}

export default getDocumentFolder;

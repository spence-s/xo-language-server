import {TextEdit, Range} from 'vscode-languageserver/node';
import Fix from './fix-builder.ts';
import type LintServer from './server.ts';
import type {DocumentFix, DocumentContext} from './types.ts';

/**
 * Builds standard LSP edits from the fixes cached for an open document.
 * Non-overlapping fixes can be returned directly; whole-document conflicts are
 * delegated to XO's multi-pass fixer using the original text, then collapsed
 * into one edit without mutating the synchronized document or writing files.
 * The originating request context also guards status from that nested XO pass.
 */
async function getDocumentFormatting(
  this: LintServer,
  uri: string,
  range?: Range,
  context?: DocumentContext,
): Promise<DocumentFix> {
  const cachedTextDocument = this.documents.get(uri);
  context ??= {document: cachedTextDocument, version: cachedTextDocument?.version, revision: this.cacheManager.configurationRevision};

  const defaultResponse = {
    ...(cachedTextDocument && {documentVersion: cachedTextDocument.version}),
    edits: [],
  };

  if (cachedTextDocument === undefined) {
    return defaultResponse;
  }

  const documentFixCache = this.cacheManager.documentFixCache.get(uri);

  if (documentFixCache === undefined || documentFixCache.size === 0) {
    return defaultResponse;
  }

  const documentFix = new Fix(cachedTextDocument, documentFixCache, range);

  const edits = documentFix.getTextEdits();

  const documentVersion = documentFix.getDocumentVersion();

  /**
   * Independent edits can be returned directly. Whole-document requests with
   * conflicts delegate to XO's own multi-pass fixer so its result stays aligned
   * with the CLI. Range requests remain conservative because a full XO fix pass
   * could modify text outside the requested range.
   */
  if (range !== undefined || !documentFix.hasOverlaps) {
    return {
      documentVersion,
      edits,
    };
  }

  const originalText = cachedTextDocument.getText();
  const report = await this.getLintResults(cachedTextDocument, {contents: originalText, fix: true, context});

  const output = report.results[0]?.output;
  if (output !== undefined && output !== '' && output !== originalText) {
    this.logger.warn('Overlapping fixes resolved through XO fix pass');
    let prefixLength = 0;
    while (prefixLength < originalText.length && prefixLength < output.length && originalText[prefixLength] === output[prefixLength]) {
      ++prefixLength;
    }

    // length of common suffix
    let suffixLength = 0;
    while (
      prefixLength + suffixLength < originalText.length
      && prefixLength + suffixLength < output.length
      && originalText[originalText.length - suffixLength - 1] === output[output.length - suffixLength - 1]
    ) {
      ++suffixLength;
    }

    // eslint-disable-next-line unicorn/prefer-string-slice
    const newText = output.substring(prefixLength, output.length - suffixLength);
    const pos0 = cachedTextDocument.positionAt(prefixLength);
    const pos1 = cachedTextDocument.positionAt(originalText.length - suffixLength);

    return {
      documentVersion,
      edits: [TextEdit.replace(Range.create(pos0, pos1), newText)],
    };
  }

  return {
    documentVersion,
    edits,
  };
}

export default getDocumentFormatting;

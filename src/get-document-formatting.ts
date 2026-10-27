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
  context ??= {document: cachedTextDocument, version: cachedTextDocument?.version, revision: this.configurationRevision};

  const defaultResponse = {
    ...(cachedTextDocument && {documentVersion: cachedTextDocument.version}),
    edits: [],
  };

  if (cachedTextDocument === undefined) {
    return defaultResponse;
  }

  const documentFixCache = this.documentFixCache.get(uri);

  if (documentFixCache === undefined || documentFixCache.size === 0) {
    return defaultResponse;
  }

  const documentFix = new Fix(cachedTextDocument, documentFixCache, range);

  if (documentFix.isEmpty()) {
    return defaultResponse;
  }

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
  const report = await this.getLintResults(cachedTextDocument, originalText, true, context);

  const output = report.results[0]?.output;
  if (output !== undefined && output !== '' && output !== originalText) {
    this.logger.warn('Overlapping fixes resolved through XO fix pass');
    const string0 = originalText;
    const string1 = output;

    let i = 0;
    while (i < string0.length && i < string1.length && string0[i] === string1[i]) {
      ++i;
    }

    // length of common suffix
    let j = 0;
    while (
      i + j < string0.length
      && i + j < string1.length
      && string0[string0.length - j - 1] === string1[string1.length - j - 1]
    ) {
      ++j;
    }

    // eslint-disable-next-line unicorn/prefer-string-slice
    const newText = string1.substring(i, string1.length - j);
    const pos0 = cachedTextDocument.positionAt(i);
    const pos1 = cachedTextDocument.positionAt(string0.length - j);

    return {
      documentVersion: documentFix.getDocumentVersion(),
      edits: [TextEdit.replace(Range.create(pos0, pos1), newText)],
    };
  }

  return {
    documentVersion,
    edits,
  };
}

export default getDocumentFormatting;

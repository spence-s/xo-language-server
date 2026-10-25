import {Range, TextEdit} from 'vscode-languageserver/node';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import type {XoFix} from './types.ts';

class Fix {
  /**
   * Detects whether a sorted candidate begins inside the previous edit.
   * The overlap filter assumes edits are ordered by their start offsets before
   * calling this predicate.
   */

  static overlaps(lastEdit: XoFix, newEdit: XoFix) {
    return Boolean(lastEdit) && lastEdit.edit.range[1] > newEdit.edit.range[0];
  }

  /**
   * Detects fixes competing for exactly the same source span.
   * Only one such edit may enter a single LSP edit batch, including competing
   * insertions at the same offset.
   */
  static sameRange(a: XoFix, b: XoFix) {
    return a.edit.range[0] === b.edit.range[0] && a.edit.range[1] === b.edit.range[1];
  }

  edits: Map<string, XoFix>;
  textDocument: TextDocument;
  hasOverlaps = false;
  range: Range | undefined;

  /**
   * Captures a document and its cached XO fixes for one formatting operation.
   * An optional range limits the edits without changing the underlying cache,
   * which remains available to later whole-document requests.
   */
  constructor(_textDocument: TextDocument, _edits: Map<string, XoFix>, _range?: Range) {
    this.edits = _edits;
    this.textDocument = _textDocument;
    this.range = _range;
  }

  /**
   * Checks whether formatting has any cached fixes to consider.
   * Callers can return an empty edit batch without attempting to infer a
   * document version from an absent fix.
   */
  isEmpty() {
    return this.edits.size === 0;
  }

  /**
   * Returns the document version used to compute the cached fixes.
   * All fixes in this batch came from the same lint pass; an empty batch
   * cannot supply a version and is therefore rejected.
   */
  getDocumentVersion(): string | number {
    const firstEdit = this.edits.values().next().value;
    if (firstEdit === undefined) {
      throw new Error('No edits recorded.');
    }

    return firstEdit.documentVersion;
  }

  /**
   * Selects fixes relevant to the requested range and orders them by their
   * original source spans. Matching ESLint's start-then-end ordering keeps
   * conflict resolution deterministic and places insertions before replacements
   * that begin at the same offset, as required when both enter one LSP edit batch.
   */
  getAllSorted() {
    const result = [];

    for (const edit of this.edits.values()) {
      let isInRange = true;

      if (this.range !== undefined) {
        const startOffset = this.textDocument.offsetAt(this.range.start);
        const endOffset = this.textDocument.offsetAt(this.range.end);

        const [startEditPosition, endEditPosition] = edit.edit.range;

        isInRange =
        // if given range completey covers the edit
          (startOffset <= startEditPosition && endOffset >= endEditPosition)
          // if edit start offset only is in range
          || (startOffset >= startEditPosition && startOffset <= endEditPosition)
          // if edit end offset only is in range
          || (endOffset >= startEditPosition && endOffset <= endEditPosition);
      }

      if (isInRange && edit.edit !== undefined) {
        result.push(edit);
      }
    }

    return result.toSorted((a, b) => {
      const startDifference = a.edit.range[0] - b.edit.range[0];
      return startDifference === 0 ? a.edit.range[1] - b.edit.range[1] : startDifference;
    });
  }

  /**
   * Produces a batch of edits that can be applied together to the original
   * document. Conflicting candidates are withheld for the caller's second XO
   * pass, and `hasOverlaps` records that the returned batch is incomplete rather
   * than incorrectly treating an ordinary second edit as evidence of overlap.
   */
  getOverlapFree() {
    const sorted = this.getAllSorted();
    if (sorted.length <= 1) {
      return sorted;
    }

    const result = [];
    let last = sorted[0]!;
    result.push(last);
    for (let i = 1; i < sorted.length; i++) {
      const current = sorted[i]!;
      if (Fix.overlaps(last, current) || Fix.sameRange(last, current)) {
        this.hasOverlaps = true;
        continue;
      }

      result.push(current);
      last = current;
    }

    return result;
  }

  /**
	 * getTextEdits
	 *
	 * Converts overlap-filtered ESLint offsets into standard LSP text edits.
	 * The document supplies UTF-16 positions, keeping these edits independent
	 * of the editor that requested formatting.
	 */
  getTextEdits() {
    const overlapFree = this.getOverlapFree();

    return overlapFree.map(editInfo =>
      TextEdit.replace(
        Range.create(
          this.textDocument.positionAt(editInfo.edit.range[0]),
          this.textDocument.positionAt(editInfo.edit.range[1]),
        ),
        editInfo.edit.text ?? '',
      ),
    );
  }
}

export default Fix;

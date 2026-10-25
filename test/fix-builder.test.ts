import {describe, test, type TestContext} from 'node:test';
import {TextDocument} from 'vscode-languageserver-textdocument';
import Fix from '../src/fix-builder.ts';
import type {XoFix} from '../src/types.ts';

/**
 * Creates the cached XO fix shape consumed by the formatting pipeline. Keeping
 * the fixture at the ESLint-offset boundary makes each test describe the exact
 * interval relationship under consideration without involving diagnostics.
 */
function createFix(start: number, end: number, text: string): XoFix {
  return {
    label: 'Fix test problem',
    documentVersion: 1,
    ruleId: 'test-rule',
    edit: {range: [start, end], text},
  };
}

void describe('Fix', () => {
  /**
   * Verifies that the common fast path retains every independent edit and does
   * not request an unnecessary second XO pass through the overlap flag.
   */
  void test('keeps non-overlapping fixes without reporting overlaps', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['first', createFix(0, 1, 'A')],
      ['second', createFix(3, 4, 'D')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A', 'D']);
    t.assert.strictEqual(fix.hasOverlaps, false);
  });

  /**
   * Protects the conflict path: a partially overlapping candidate must be
   * withheld from the LSP batch and recorded for the second XO pass.
   */
  void test('filters partially overlapping fixes and reports the conflict', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['first', createFix(0, 3, 'A')],
      ['second', createFix(2, 4, 'B')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A']);
    t.assert.strictEqual(fix.hasOverlaps, true);
  });

  /**
   * Ensures identical replacements do not enter the same edit array, where the
   * client would otherwise receive two mutations of the same original text.
   */
  void test('treats identical replacement ranges as conflicting', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['first', createFix(1, 3, 'A')],
      ['second', createFix(1, 3, 'B')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A']);
    t.assert.strictEqual(fix.hasOverlaps, true);
  });

  /**
   * Treats independently generated insertions at one point conservatively,
   * because their semantic order is not represented by XO's fix cache.
   */
  void test('treats insertions at the same offset as conflicting', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['first', createFix(2, 2, 'A')],
      ['second', createFix(2, 2, 'B')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A']);
    t.assert.strictEqual(fix.hasOverlaps, true);
  });

  /**
   * Confirms that end-exclusive adjacent ranges remain independent and can be
   * sent together without triggering the slower conflict-recovery path.
   */
  void test('keeps adjacent replacement ranges', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['first', createFix(0, 2, 'A')],
      ['second', createFix(2, 4, 'B')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A', 'B']);
    t.assert.strictEqual(fix.hasOverlaps, false);
  });

  /**
   * Verifies deterministic same-position ordering regardless of cache insertion
   * order so the LSP client receives an insertion before the replacement.
   */
  void test('orders an insertion before a replacement at the same start', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['replacement', createFix(2, 4, 'B')],
      ['insertion', createFix(2, 2, 'A')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A', 'B']);
    t.assert.strictEqual(fix.hasOverlaps, false);
  });

  /**
   * Ensures a discarded nested fix does not become the comparison anchor and
   * incorrectly exclude a later edit adjacent to the accepted outer fix.
   */
  void test('compares later fixes with the last accepted edit', (t: TestContext) => {
    const document = TextDocument.create('file:///test.js', 'javascript', 1, 'abcdef');
    const fix = new Fix(document, new Map([
      ['outer', createFix(0, 5, 'A')],
      ['nested', createFix(2, 3, 'B')],
      ['adjacent', createFix(5, 6, 'C')],
    ]));

    const edits = fix.getTextEdits();

    t.assert.deepStrictEqual(edits.map(edit => edit.newText), ['A', 'C']);
    t.assert.strictEqual(fix.hasOverlaps, true);
  });
});

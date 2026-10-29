import {describe, test, type TestContext} from 'node:test';
import {Range} from 'vscode-languageserver';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {CacheManager} from '../src/cache-manager.ts';
import getDocumentFormatting from '../src/get-document-formatting.ts';
import type LintServer from '../src/server.ts';
import type {XoFix} from '../src/types.ts';

/**
 * Creates a cached fix tied to the document version used throughout these
 * formatting tests. The production cache stores this shape after linting and
 * the formatter converts its source offsets into LSP text edits.
 */
function createFix(start: number, end: number, text: string): XoFix {
  return {
    label: 'Fix test problem',
    documentVersion: 1,
    ruleId: 'test-rule',
    edit: {range: [start, end], text},
  };
}

void describe('getDocumentFormatting', () => {
  /**
   * Exercises the normal formatting path and ensures independent cached fixes
   * avoid the additional XO lint required only for conflicting edits.
   */
  void test('returns non-overlapping fixes without a second lint pass', async (t: TestContext) => {
    const uri = 'file:///test.js';
    const document = TextDocument.create(uri, 'javascript', 1, 'abcdef');
    const getLintResults = t.mock.fn();
    const cacheManager = new CacheManager();
    cacheManager.documentFixCache.set(uri, new Map([
      ['first', createFix(0, 1, 'A')],
      ['second', createFix(3, 4, 'D')],
    ]));
    const server = {
      documents: new Map([[uri, document]]),
      cacheManager,
      getLintResults,
      logger: {warn: t.mock.fn()},
    } as unknown as LintServer;

    const result = await getDocumentFormatting.call(server, uri);

    t.assert.strictEqual(result.documentVersion, 1);
    t.assert.strictEqual(TextDocument.applyEdits(document, result.edits), 'AbcDef');
    t.assert.strictEqual(getLintResults.mock.callCount(), 0);
  });

  /**
   * Verifies that a discarded overlapping fix delegates the original document
   * to XO and that the final edit reproduces XO's authoritative fixed output.
   */
  void test('runs XO fixing on the original text when cached fixes overlap', async (t: TestContext) => {
    const uri = 'file:///test.js';
    const document = TextDocument.create(uri, 'javascript', 1, 'abcdef');
    /**
     * Represents XO's authoritative fix pass while preserving the production
     * call signature so the test can inspect the original contents and fix flag.
     */
    const getLintResults = t.mock.fn(async (
      _document: TextDocument,
      _options?: Parameters<LintServer['getLintResults']>[1],
    ) => ({
      results: [{output: 'XYef'}],
    }));
    const cacheManager = new CacheManager();
    cacheManager.documentFixCache.set(uri, new Map([
      ['first', createFix(0, 3, 'X')],
      ['second', createFix(2, 4, 'Y')],
    ]));
    const server = {
      documents: new Map([[uri, document]]),
      cacheManager,
      getLintResults,
      logger: {warn: t.mock.fn()},
    } as unknown as LintServer;

    const result = await getDocumentFormatting.call(server, uri);

    t.assert.strictEqual(result.documentVersion, 1);
    t.assert.strictEqual(TextDocument.applyEdits(document, result.edits), 'XYef');
    t.assert.strictEqual(getLintResults.mock.callCount(), 1);
    t.assert.strictEqual(getLintResults.mock.calls[0]?.arguments[1]?.contents, 'abcdef');
    t.assert.strictEqual(getLintResults.mock.calls[0]?.arguments[1]?.fix, true);
  });

  /**
   * Covers a defensive fallback where cached fixes exist but XO does not return
   * fixed output, preserving the valid first batch rather than losing all fixes.
   */
  void test('returns the safe first batch when XO has no fixed output', async (t: TestContext) => {
    const uri = 'file:///test.js';
    const document = TextDocument.create(uri, 'javascript', 1, 'abcdef');
    /**
     * Represents the defensive case where XO receives the original text with
     * fixing enabled but does not provide a transformed output string.
     */
    const getLintResults = t.mock.fn(async (
      _document: TextDocument,
      _options?: Parameters<LintServer['getLintResults']>[1],
    ) => ({results: [{}]}));
    const cacheManager = new CacheManager();
    cacheManager.documentFixCache.set(uri, new Map([
      ['first', createFix(0, 3, 'X')],
      ['second', createFix(2, 4, 'Y')],
    ]));
    const server = {
      documents: new Map([[uri, document]]),
      cacheManager,
      getLintResults,
      logger: {warn: t.mock.fn()},
    } as unknown as LintServer;

    const result = await getDocumentFormatting.call(server, uri);

    t.assert.strictEqual(result.documentVersion, 1);
    t.assert.strictEqual(TextDocument.applyEdits(document, result.edits), 'Xdef');
    t.assert.strictEqual(result.edits.length, 1);
    t.assert.strictEqual(getLintResults.mock.callCount(), 1);
  });

  /**
   * Keeps range formatting bounded to the cached in-range batch. Running XO's
   * whole-document fixer here could return edits outside the requested range.
   */
  void test('does not run whole-document XO fixing for overlapping range edits', async (t: TestContext) => {
    const uri = 'file:///test.js';
    const document = TextDocument.create(uri, 'javascript', 1, 'abcdef');
    const getLintResults = t.mock.fn();
    const cacheManager = new CacheManager();
    cacheManager.documentFixCache.set(uri, new Map([
      ['first', createFix(0, 3, 'X')],
      ['second', createFix(2, 4, 'Y')],
    ]));
    const server = {
      documents: new Map([[uri, document]]),
      cacheManager,
      getLintResults,
      logger: {warn: t.mock.fn()},
    } as unknown as LintServer;

    const result = await getDocumentFormatting.call(
      server,
      uri,
      Range.create(document.positionAt(0), document.positionAt(4)),
    );

    t.assert.strictEqual(TextDocument.applyEdits(document, result.edits), 'Xdef');
    t.assert.strictEqual(result.edits.length, 1);
    t.assert.strictEqual(getLintResults.mock.callCount(), 0);
  });
});

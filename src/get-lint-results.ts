import {URI} from 'vscode-uri';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import type LintServer from './server.ts';
import type {XoResult, LintTextOptions, DocumentContext} from './types.ts';

const legacyDefaultLanguages = new Set([
  'javascript',
  'javascriptreact',
  'typescript',
  'typescriptreact',
]);

const defaultLanguages = new Set([
  ...legacyDefaultLanguages,
  'vue',
  'svelte',
  'astro',
  'html',
  'markdown',
  'json',
  'jsonc',
  'json5',
  'css',
]);

/**
 * Resolves the project and editor options needed to lint one document, then
 * delegates to the workspace's XO installation with explicit absolute paths,
 * without changing process-wide state. Success status belongs to the originating
 * operation, even when configuration changed before this nested call started.
 * Capture the text before asynchronous preparation can observe a newer buffer.
 */
async function getLintResults(
  this: LintServer,
  document: TextDocument,
  {contents = document.getText(), fix, context}: {
    contents?: string;
    fix?: boolean;
    context?: DocumentContext;
  } = {},
): Promise<XoResult> {
  context ??= {document: this.documents.get(document.uri), version: document.version, revision: this.cacheManager.configurationRevision};

  // first we resolve all the configs we need
  const [
    {uri: folderUri = ''} = {},
    {
      options = {},
      validate = null,
    },
  ] = await Promise.all([
    this.getDocumentFolder(document),
    this.getDocumentConfig(document),
  ]);

  // if we can't find a valid folder, then the user
  // has likely opened a JS file from another location
  // so we will just bail out of linting early
  if (folderUri === '') {
    const error = new Error('No valid xo folder could be found for this file. Skipping linting.');
    this.logger.error(error);
    return {
      cwd: folderUri,
      results: [],
      warningCount: 0,
      errorCount: 0,
      fixableErrorCount: 0,
      fixableWarningCount: 0,
      rulesMeta: {},
    };
  }

  const {xo, version} = await this.resolveXo(document);
  const isLegacyDefaultLanguage = legacyDefaultLanguages.has(document.languageId);
  const isAdditionalDefaultDocument =
    defaultLanguages.has(document.languageId)
    || /\.(?:vue|svelte|astro|html|md|json|jsonc|json5|css)$/iv.test(URI.parse(document.uri).fsPath);
  const xoMajorVersion = Number(version.split('.', 1)[0]);
  const shouldLint = validate === null
    ? isLegacyDefaultLanguage || (isAdditionalDefaultDocument && xoMajorVersion >= 5)
    : validate.includes(document.languageId);

  if (!shouldLint) {
    return {
      cwd: folderUri,
      results: [],
      warningCount: 0,
      errorCount: 0,
      fixableErrorCount: 0,
      fixableWarningCount: 0,
      rulesMeta: {},
    };
  }

  const {fsPath: documentFsPath} = URI.parse(document.uri);
  const {fsPath: folderFsPath} = URI.parse(folderUri);

  const lintTextOptions: LintTextOptions = {
    ...options,
    // set the options needed for internal xo config resolution
    cwd: folderFsPath,
    filePath: documentFsPath,
    warnIgnored: false,
    ...(fix !== undefined && {fix}),
  };

  const result = await xo.lintText(contents, lintTextOptions);
  if (
    context.document !== undefined
    && this.documents.get(document.uri) === context.document
    && context.document.version === context.version
    && this.cacheManager.configurationRevision === context.revision
  ) {
    this.reportStatus(document.uri);
  }

  return result;
}

export default getLintResults;

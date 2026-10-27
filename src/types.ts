import type {TextDocument} from 'vscode-languageserver-textdocument';
import type {TextEdit} from 'vscode-languageserver/node';
import type {ESLint, Rule, Linter} from 'eslint';

export type XoLintResult = {
  errorCount: number;
  warningCount: number;
  fixableErrorCount: number;
  fixableWarningCount: number;
  results: ESLint.LintResult[];
  rulesMeta: Record<string, Rule.RuleMetaData>;
};

export type SeverityOption = 'off' | 'warn' | 'error' | 'info';

export type XoResult = XoLintResult & ESLint.LintResultData;

export type LintTextOptions = {
  /**
  * The absolute document path used by XO to resolve rules and ignored files.
  */
  filePath: string;
  /**
  * Suppress ignored-file warnings when linting editor buffers.
  */
  warnIgnored?: boolean;
} & XoConfigOptions & LinterOptions;

export type Xo = {
  lintText(text: string, options?: LintTextOptions): Promise<XoResult>;
};

export type ResolvedXo = {
  xo: Xo;
  version: string;
};

export type FormatOption = {
  enable: boolean;
};

export type XoConfig = {
  enable?: boolean;
  options?: XoConfigOptions;
  overrideSeverity?: SeverityOption;
  debounce?: number;
  path?: string;
  // Null explicitly requests defaults selected from the resolved XO version.
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  validate?: string[] | null;
  format?: FormatOption;
};

export type XoFix = {
  label: string;
  documentVersion: string | number;
  ruleId: string;
  edit: Rule.Fix;
};

/**
 * The originating state must survive intermediate awaits before XO starts.
*/
export type DocumentContext = {
  document: TextDocument | undefined;
  version: number | undefined;
  revision: number;
};

export type DocumentFix = {
  documentVersion?: string | number;
  edits: TextEdit[];
};

export type {Linter} from 'eslint';

export type Space = boolean | number | string | undefined;

export type XoConfigOptions = {
  /**
	* Use spaces for indentation.
	 *
	* Tabs are used if the value is `false`, otherwise the value is the number of spaces to use or true, the default number of spaces is 2.
	*/
  space?: Space;

  /**
	* Use semicolons at the end of statements or error for semi-colon usage.
	*/
  semicolon?: boolean;

  /**
	* Add React support.
	*/
  react?: boolean;

  /**
	* Files to ignore, can be a glob or array of globs.
	*/
  ignores?: string | string[];
};

export type LinterOptions = {
  /**
	* The current working directory to use for relative paths.
	*/
  cwd: string;

  /**
	* Write fixes to the files.
	*/
  fix?: boolean;

  /**
	* The path to the file being linted.
	*/
  filePath?: string;

  /**
	* If true, show only errors and NOT warnings. false by default.
	*/
  quiet?: boolean;

  /**
	* Auto-configure type aware linting on unincluded TS files.
	 *
	* Ensures that TypeScript files are linted with the type-aware parser even if they are not explicitly included in the tsconfig.
	 *
	*/
  ts?: boolean;

  /**
	* Custom path to config to use for the linter.
	*/
  configPath?: string;
};

export type XoConfigItem = XoConfigOptions
  & Omit<Linter.Config, 'files' | 'ignores'> & {
    /**
	* An array of glob patterns indicating the files that the configuration object should apply to. If not specified, the configuration object applies to all files.
		 *
	* @see [Ignore Patterns](https://eslint.org/docs/latest/user-guide/configuring/configuration-files-new#excluding-files-with-ignores)
	*/
    files?: string | string[] | undefined;

    /**
	* An array of glob patterns indicating the files that the configuration object should not apply to. If not specified, the configuration object applies to all files matched by files.
		 *
	* @see [Ignore Patterns](https://eslint.org/docs/latest/user-guide/configuring/configuration-files-new#excluding-files-with-ignores)
	*/
    ignores?: string | string[] | undefined;
  };

export type FlatXoConfig = XoConfigItem | XoConfigItem[];


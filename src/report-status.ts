import * as path from 'node:path';
import {inspect} from 'node:util';
import type LintServer from './server.ts';

/**
 * Server-to-client notification for the last operational failure in an XO
 * project. Clients can handle this notification without capability negotiation.
 */
export const xoStatusNotification = 'xo/status';

/**
 * Project status for editor UI, separate from ordinary lint diagnostics. The
 * scope is the discovered XO package URI, or the triggering document URI when
 * discovery failed. Ready clears an earlier error after XO actually runs again;
 * it does not guarantee that every operation or document in the project works.
 */
export type XoStatusParameters = {
  scopeUri: string;
} & ({state: 'error'; message: string} | {state: 'ready'});

/**
 * Logs operational failures and publishes the last observed error for a project
 * through XO status notifications. Cached discovery avoids doing more I/O
 * while handling an error; before discovery succeeds, the document is the scope.
 * Only an actual successful XO run calls this without an error. This is a last
 * failure indicator, not an aggregate health check of every server feature.
 */
export function reportStatus(this: LintServer, uri: string, error?: Error): void {
  if (error) {
    this.logger.error(inspect(error));
  }

  const scopeUri = this.foldersCache.get(path.dirname(uri))?.uri ?? uri;
  const previous = this.statusErrors.get(scopeUri);
  if (previous === error?.message) {
    return;
  }

  if (error) {
    this.statusErrors.set(scopeUri, error.message);
  } else {
    this.statusErrors.delete(scopeUri);
  }

  const status: XoStatusParameters = error
    ? {scopeUri, state: 'error', message: error.message}
    : {scopeUri, state: 'ready'};
  void this.connection.sendNotification(xoStatusNotification, status);
}


import {inspect} from 'node:util';
import type LintServer from './server.ts';

/**
 * log a message to the client console
 */
export function log(this: LintServer, message: unknown): void {
  this.connection.console.log(typeof message === 'string' ? message : inspect(message));
}

/**
 * Reports a lint or configuration failure through the LSP logging channel.
 * Keeping both the message and stack on the protocol connection avoids
 * ordinary stdout logging that would break a stdio editor session. Error
 * inspection also preserves nested causes, such as XO wrapping a syntax error.
 */
export function logError(this: LintServer, error: Error): void {
  this.connection.console.error(inspect(error));
}

import {inspect} from 'node:util';
import type LintServer from './server.ts';

/**
 * log a message to the client console
 * in a console.log type of way - primarily used
 * for development and debugging
 */
export function log(this: LintServer, ...messages: unknown[]): void {
  this.connection.console.log(
    // eslint-disable-next-line unicorn/no-array-reduce
    messages.reduce((acc: string, message: unknown) => {
      if (message instanceof Map) {
        message = `Map(${JSON.stringify([...message], null, 2)})`;
      }

      if (typeof message === 'object') {
        message = JSON.stringify(message, null, 2);
      }

      return acc.concat(`${message as string} `);
    }, '[server] '),
  );
}

/**
 * Reports a lint or configuration failure through the LSP logging channel.
 * Keeping both the message and stack on the protocol connection avoids
 * ordinary stdout logging that would break a stdio editor session. Error
 * inspection also preserves nested causes, such as XO wrapping a syntax error.
 */
export function logError(this: LintServer, error: Error): void {
  this.connection.console.error(`[server] ${inspect(error)}`);
}

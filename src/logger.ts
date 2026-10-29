import {inspect} from 'node:util';
import type {
  Connection,
  RemoteConsole,
} from 'vscode-languageserver';

export class Logger implements RemoteConsole {
  connection: Connection;
  initialize: RemoteConsole['initialize'];
  fillServerCapabilities: RemoteConsole['fillServerCapabilities'];

  /**
   * Report errors without requiring callers to stringify Error objects.
   * Inspect non-string values to retain useful details such as stack traces.
   */
  error = (message: unknown): void => {
    this.connection.console.error(`[xo-language-server] ${new Date().toISOString()} ${typeof message === 'string' ? message : inspect(message)}`);
  };

  /**
   * Report warnings with the same support for Error objects as errors.
   * Preserve strings and inspect other values before sending them to the client.
   */
  warn = (message: unknown): void => {
    this.connection.console.warn(`[xo-language-server] ${new Date().toISOString()} ${typeof message === 'string' ? message : inspect(message)}`);
  };

  /**
   * Send informational messages while allowing callers to pass objects directly.
   * Preserve strings so ordinary messages are not wrapped in inspection quotes.
   */
  info = (message: unknown): void => {
    this.connection.console.info(`[xo-language-server] ${new Date().toISOString()} ${typeof message === 'string' ? message : inspect(message)}`);
  };

  /**
   * Log arbitrary values through the connection's existing remote console.
   * Inspect non-string values because the protocol accepts only string messages.
   */
  log = (message: unknown): void => {
    this.connection.console.log(`[xo-language-server] ${new Date().toISOString()} ${typeof message === 'string' ? message : inspect(message)}`);
  };

  /**
   * Send debug values without requiring callers to serialize objects themselves.
   * Keep string messages unchanged and inspect all other values for the client.
   */
  debug = (message: unknown): void => {
    this.connection.console.debug(`[xo-language-server] ${new Date().toISOString()} ${typeof message === 'string' ? message : inspect(message)}`);
  };

  /**
   * Keep the connection's console lifecycle intact while allowing logging
   * methods to inspect non-string values at the protocol boundary.
   */
  constructor(connection: Connection) {
    this.connection = connection;
    this.initialize = connection.console.initialize.bind(connection.console);
    this.fillServerCapabilities = connection.console.fillServerCapabilities.bind(connection.console);
  }
}

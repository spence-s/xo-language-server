import {inspect} from 'node:util';
import type {
  Connection,
  RemoteConsole,
} from 'vscode-languageserver';

class Console implements RemoteConsole {
  connection: Connection;
  initialize: RemoteConsole['initialize'];
  fillServerCapabilities: RemoteConsole['fillServerCapabilities'];
  error: RemoteConsole['error'];
  warn: RemoteConsole['warn'];
  info: RemoteConsole['info'];
  log: RemoteConsole['log'];
  debug: RemoteConsole['debug'];

  /**
   * Delegate the remote console API to the connection's existing console.
   * Bind each function to preserve its original receiver, including the
   * lifecycle methods required by the RemoteConsole interface.
   */
  constructor(connection: Connection) {
    this.connection = connection;
    this.initialize = connection.console.initialize.bind(connection.console);
    this.fillServerCapabilities = connection.console.fillServerCapabilities.bind(connection.console);
    this.error = connection.console.error.bind(connection.console);
    this.warn = connection.console.warn.bind(connection.console);
    this.info = connection.console.info.bind(connection.console);
    this.log = connection.console.log.bind(connection.console);
    this.debug = connection.console.debug.bind(connection.console);
  }
}

export class Logger extends Console {
  /**
   * Report errors without requiring callers to stringify Error objects.
   * Inspect non-string values to retain useful details such as stack traces.
   */
  override error = (message: unknown): void => {
    this.connection.console.error(typeof message === 'string' ? message : inspect(message));
  };

  /**
   * Report warnings with the same support for Error objects as errors.
   * Preserve strings and inspect other values before sending them to the client.
   */
  override warn = (message: unknown): void => {
    this.connection.console.warn(typeof message === 'string' ? message : inspect(message));
  };

  /**
   * Send informational messages while allowing callers to pass objects directly.
   * Preserve strings so ordinary messages are not wrapped in inspection quotes.
   */
  override info = (message: unknown): void => {
    this.connection.console.info(typeof message === 'string' ? message : inspect(message));
  };

  /**
   * Log arbitrary values through the connection's existing remote console.
   * Inspect non-string values because the protocol accepts only string messages.
   */
  override log = (message: unknown): void => {
    this.connection.console.log(typeof message === 'string' ? message : inspect(message));
  };

  /**
   * Send debug values without requiring callers to serialize objects themselves.
   * Keep string messages unchanged and inspect all other values for the client.
   */
  override debug = (message: unknown): void => {
    this.connection.console.debug(typeof message === 'string' ? message : inspect(message));
  };
}

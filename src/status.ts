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

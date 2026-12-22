import type { ProviderFlowState } from './hooks/useOAuthFlows';

/**
 * The hub session a reload could return to. Null: there is none, so forget any earlier one.
 * Undefined: nothing has happened yet, so an earlier one may still be resumed.
 * Once the hub has accepted the address there is nothing left to paste.
 */
export const pendingSignIn = (open: boolean, flow: ProviderFlowState): string | null | undefined =>
  flow.status === undefined
    ? undefined
    : open && flow.state && flow.callbackStatus !== 'success'
      ? flow.state
      : null;

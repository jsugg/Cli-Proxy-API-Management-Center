/**
 * The sign-in under way in this tab. Phones discard the panel's tab while the owner is on the
 * provider's page; this is just enough to come back to the paste step. Never a code or token.
 */

import { isRecord } from '@/utils/helpers';

export interface SignInSession {
  /** Identifies the session on the hub. */
  state: string;
  provider: string;
  /** Credential file being signed in again. */
  name: string;
  startedAt: number;
}

const SIGN_IN_SESSION_KEY = 'oauth.accountSignIn';
/** The hub forgets a session after this long. */
export const SIGN_IN_SESSION_TTL_MS = 30 * 60_000;

export function saveSignInSession({ state, provider, name, startedAt }: SignInSession): void {
  try {
    sessionStorage.setItem(
      SIGN_IN_SESSION_KEY,
      JSON.stringify({ state, provider, name, startedAt })
    );
  } catch {
    // Without storage the sign-in still works; it just cannot survive a reload.
  }
}

export function clearSignInSession(): void {
  try {
    sessionStorage.removeItem(SIGN_IN_SESSION_KEY);
  } catch {
    // Nothing was stored.
  }
}

export function readSignInSession(nowMs: number): SignInSession | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(SIGN_IN_SESSION_KEY) ?? 'null');
    if (
      isRecord(value) &&
      typeof value.state === 'string' &&
      value.state &&
      typeof value.provider === 'string' &&
      typeof value.name === 'string' &&
      typeof value.startedAt === 'number' &&
      nowMs - value.startedAt < SIGN_IN_SESSION_TTL_MS
    ) {
      const { state, provider, name, startedAt } = value;
      return { state, provider, name, startedAt };
    }
  } catch {
    // Blocked or damaged: treat as absent.
  }
  clearSignInSession();
  return null;
}

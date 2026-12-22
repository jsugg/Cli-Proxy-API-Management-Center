/** Hub sign-in failures the owner can act on, by the hub's fixed wording. */
const KNOWN_ERRORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/timeout waiting|unknown or expired state|not pending/i, 'error_expired'],
  [/does not match target credential/i, 'error_wrong_account'],
  [/failed to exchange/i, 'error_code_rejected'],
  [/^bad request$|access_denied/i, 'error_refused'],
  [/state code error|state mismatch|invalid state/i, 'callback_state_mismatch'],
];

/** Key under `auth_login`, or null to show the hub's own text. */
export const oauthErrorKey = (message: string | undefined): string | null =>
  KNOWN_ERRORS.find(([pattern]) => pattern.test(message?.trim() ?? ''))?.[1] ?? null;

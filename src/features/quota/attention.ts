/**
 * The header's attention filter works on a snapshot: the accounts whose last read had failed
 * when the filter was turned on. Refreshing one of them (status goes to loading) keeps it in
 * view, and the filter closes only once none of them is still failing or being read.
 */

type StatusLike = { status: string; failure?: unknown; resetPending?: unknown } | undefined;

/**
 * True also when an earlier reading is still shown after the failure. Waiting for the numbers
 * after a spent reset is not a failure.
 */
export const lastReadFailed = (state: StatusLike): boolean =>
  !state?.resetPending && (state?.status === 'error' || Boolean(state?.failure));

export function attentionSnapshot(
  keys: Iterable<string>,
  stateFor: (key: string) => StatusLike
): Set<string> {
  const failed = new Set<string>();
  for (const key of keys) if (lastReadFailed(stateFor(key))) failed.add(key);
  return failed;
}

export function attentionSettled(
  keys: ReadonlySet<string>,
  stateFor: (key: string) => StatusLike
): boolean {
  for (const key of keys) {
    const state = stateFor(key);
    if (lastReadFailed(state) || state?.status === 'loading') return false;
  }
  return true;
}

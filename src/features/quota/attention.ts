/**
 * The header's attention filter works on a snapshot: the accounts whose last read had failed
 * when the filter was turned on. Refreshing one of them (status goes to loading) keeps it in
 * view, and the filter closes only once none of them is still failing or being read.
 */

type StatusLike = { status: string } | undefined;

export function attentionSnapshot(
  keys: Iterable<string>,
  stateFor: (key: string) => StatusLike
): Set<string> {
  const failed = new Set<string>();
  for (const key of keys) if (stateFor(key)?.status === 'error') failed.add(key);
  return failed;
}

export function attentionSettled(
  keys: ReadonlySet<string>,
  stateFor: (key: string) => StatusLike
): boolean {
  for (const key of keys) {
    const status = stateFor(key)?.status;
    if (status === 'error' || status === 'loading') return false;
  }
  return true;
}

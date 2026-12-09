import { expect, test } from 'bun:test';
import { attentionSnapshot, attentionSettled } from '../src/features/quota/attention';

type State = { status: 'idle' | 'loading' | 'success' | 'error' } | undefined;
const states = new Map<string, State>();
const stateFor = (key: string) => states.get(key);

test('the snapshot holds the accounts that failed when the filter was turned on', () => {
  states.clear();
  states.set('a', { status: 'error' });
  states.set('b', { status: 'success' });
  states.set('c', { status: 'error' });
  expect([...attentionSnapshot(['a', 'b', 'c'], stateFor)]).toEqual(['a', 'c']);
});

test('a refreshing account keeps the filter open; it settles once none still fail', () => {
  states.clear();
  const keys = new Set(['a', 'c']);
  states.set('a', { status: 'loading' });
  states.set('c', { status: 'success' });
  expect(attentionSettled(keys, stateFor)).toBe(false);
  states.set('a', { status: 'error' });
  expect(attentionSettled(keys, stateFor)).toBe(false);
  states.set('a', { status: 'success' });
  expect(attentionSettled(keys, stateFor)).toBe(true);
});

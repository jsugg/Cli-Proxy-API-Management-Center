import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { OAuthFlowDialog } from '@/features/oauth/components/OAuthFlowDialog';
import { resolveFlowView } from '@/features/oauth/flowView';
import type { ProviderFlowState } from '@/features/oauth/hooks/useOAuthFlows';
import { pendingSignIn } from '@/features/oauth/pendingSignIn';
import {
  SIGN_IN_SESSION_TTL_MS,
  clearSignInSession,
  readSignInSession,
  saveSignInSession,
} from '@/services/storage/signInSession';
import { useAuthStore } from '@/stores';

const now = Date.parse('2026-12-22T03:00:00Z');
const session = { state: 'st-1', provider: 'anthropic', name: 'claude-a.json', startedAt: now };
const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
});
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
  else Reflect.deleteProperty(globalThis, 'sessionStorage');
});

describe('what survives a discarded tab', () => {
  test('is the state, provider, account name and start time, and nothing else', () => {
    saveSignInSession({
      ...session,
      url: 'https://a.test',
      callbackUrl: 'http://localhost/callback?code=secret',
    } as never);
    expect([...stored.values()].map((value) => JSON.parse(value) as unknown)).toEqual([session]);
    expect([...stored.values()].join()).not.toContain('secret');
    expect(readSignInSession(now)).toEqual(session);
  });

  test('ends with the hub session, and an ended or damaged record is removed', () => {
    saveSignInSession(session);
    expect(readSignInSession(now + SIGN_IN_SESSION_TTL_MS - 1)).toEqual(session);
    expect(readSignInSession(now + SIGN_IN_SESSION_TTL_MS)).toBeNull();
    expect(stored.size).toBe(0);
    for (const damaged of ['{', '{}', JSON.stringify({ ...session, state: '' })]) {
      saveSignInSession(session);
      stored.set([...stored.keys()][0], damaged);
      expect(readSignInSession(now)).toBeNull();
      expect(stored.size).toBe(0);
    }
  });

  test('is cleared on request', () => {
    saveSignInSession(session);
    clearSignInSession();
    expect(stored.size).toBe(0);
  });

  test('blocked storage never breaks the sign-in', () => {
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    expect(() => saveSignInSession(session)).not.toThrow();
    expect(readSignInSession(now)).toBeNull();
  });
});

describe('when a sign-in can be resumed', () => {
  test('from the moment the hub opened it until the address was accepted', () => {
    // Before the first request nothing is known, so an earlier record is left alone.
    expect(pendingSignIn(true, {})).toBeUndefined();
    expect(pendingSignIn(true, { status: 'waiting' })).toBeNull();
    const waiting = { status: 'waiting', state: 'st-1', url: 'https://a.test' };
    expect(pendingSignIn(true, waiting)).toBe('st-1');
    // A lost connection does not end the hub's session.
    expect(pendingSignIn(true, { ...waiting, status: 'error' })).toBe('st-1');
    expect(pendingSignIn(true, { ...waiting, callbackStatus: 'error' })).toBe('st-1');
    expect(pendingSignIn(true, { ...waiting, callbackStatus: 'success' })).toBeNull();
    expect(pendingSignIn(true, { status: 'success' })).toBeNull();
    expect(pendingSignIn(true, { status: 'error', error: 'expired' })).toBeNull();
    expect(pendingSignIn(false, waiting)).toBeNull();
  });
});

describe('the resumed dialog', () => {
  const t = i18n.cloneInstance({ lng: 'en' });
  const render = (state: ProviderFlowState) =>
    renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: t },
        createElement(OAuthFlowDialog, {
          open: true,
          providerId: 'anthropic',
          heading: { title: 'Sign in again', caption: 'a', icon: '' },
          state,
          text: (suffix: string) => t.t(`auth_login.anthropic_${suffix}`),
          supportsCallback: true,
          account: true,
          onStart: () => {},
          onCancel: () => {},
          onCallbackChange: () => {},
          onCallbackSubmit: () => {},
          onViewAuthFiles: () => {},
          onClose: () => {},
        })
      )
    );

  test('goes straight to the paste step and offers a new link', () => {
    const resumed: ProviderFlowState = { status: 'waiting', state: 'st-1', polling: true };
    expect(resolveFlowView(resumed)).toBe('flow');
    const markup = render(resumed);
    expect(markup).toContain('This sign-in is still open');
    expect(markup).toContain('Start over');
    expect(markup).not.toMatch(/<input[^>]*disabled/);
    expect(markup).not.toContain('Generating');
    // A dropped connection keeps the paste step too.
    expect(resolveFlowView({ ...resumed, status: 'error' })).toBe('flow');
  });

  test('says when the hub no longer knows the session', () => {
    const markup = render({ status: 'error', error: t.t('auth_login.error_expired') });
    expect(markup).toContain('This sign-in has expired. Start over to get a new link.');
    expect(markup).toContain('Start over</button>');
  });
});

test('logging out forgets the sign-in under way', () => {
  saveSignInSession(session);
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  try {
    useAuthStore.getState().logout();
  } finally {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
  expect(stored.size).toBe(0);
});

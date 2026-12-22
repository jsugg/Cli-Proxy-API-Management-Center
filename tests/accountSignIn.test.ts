import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { apiClient } from '@/services/api/client';
import { oauthApi } from '@/services/api/oauth';
import { accountSignInCard } from '@/features/oauth/accountSignIn';
import { checkCallbackUrl, cleanCallbackInput } from '@/features/oauth/callbackUrl';
import { OAuthFlowDialog } from '@/features/oauth/components/OAuthFlowDialog';
import { createOAuthAttempts } from '@/features/oauth/oauthAttempts';
import { oauthErrorKey } from '@/features/oauth/oauthErrors';

const t = i18n.cloneInstance({ lng: 'en' });
const address = 'http://localhost:54545/callback?code=abc%23x&state=st-1';

afterEach(() => mock.restore());

describe('pasted final address', () => {
  test.each([
    ['as copied', address],
    ['stray whitespace', `  \n${address}\t `],
    ['a line break in the middle', address.replace('code=', 'code=\n')],
    ['pasted twice in a row', address + address],
    ['pasted twice with a gap', `${address}  ${address}`],
    ['text around it', `Address: ${address}`],
    ['without its scheme', address.replace('http://', '')],
  ])('%s', (_name, input) => {
    expect(cleanCallbackInput(input, 'st-1')).toBe(address);
  });

  test('of two different attempts, the one from this sign-in is used', () => {
    const old = address.replace('st-1', 'st-0').replace('abc', 'old');
    expect(cleanCallbackInput(old + address, 'st-1')).toBe(address);
    expect(cleanCallbackInput(address + old, 'st-1')).toBe(address);
  });

  test('addresses inside the query are not mistaken for a second paste', () => {
    const google =
      'http://localhost:51121/oauth-callback?state=st-1&code=4/0A&scope=email%20https://www.googleapis.com/auth/cloud-platform';
    expect(cleanCallbackInput(google, 'st-1')).toBe(google);
    expect(cleanCallbackInput(google + google, 'st-1')).toBe(google);
  });

  test('input without an address is left alone', () => {
    expect(cleanCallbackInput('  abc123 ', 'st-1')).toBe('abc123');
  });

  test('says precisely what is wrong before anything is sent', () => {
    expect(checkCallbackUrl(address, 'st-1')).toBeNull();
    expect(
      checkCallbackUrl('http://localhost/cb?error=access_denied&state=st-1', 'st-1')
    ).toBeNull();
    expect(checkCallbackUrl(address, 'other')).toBe('callback_state_mismatch');
    for (const input of ['abc', 'http://localhost:54545/callback', address.split('&')[0]]) {
      expect(checkCallbackUrl(input, 'st-1')).toBe('callback_invalid');
    }
  });
});

describe('signing one account in again', () => {
  test('starts a session bound to that credential', async () => {
    const post = spyOn(apiClient, 'post').mockResolvedValue({ url: 'https://a.test', state: 's' });
    await oauthApi.startAuth('anthropic', undefined, { name: 'claude-a.json' });
    expect(post).toHaveBeenCalledWith(
      '/oauth/auth-url',
      { provider: 'claude', name: 'claude-a.json', is_webui: false },
      undefined
    );
  });

  test('is offered for the providers the panel can sign in, by their own login entry', () => {
    const card = (patch: object) => accountSignInCard({ name: 'a.json', ...patch })?.id;
    expect(card({ provider: 'claude' })).toBe('anthropic');
    expect(card({ provider: 'codex' })).toBe('codex');
    expect(card({ provider: 'kimi', oauth_provider: 'kimi-ai' })).toBe('kimi-ai');
    expect(card({ provider: 'some-plugin' })).toBeUndefined();
    expect(card({ provider: 'claude', runtimeOnly: true })).toBeUndefined();
  });

  test('hub failures become instructions', () => {
    expect(oauthErrorKey('Timeout waiting for OAuth callback')).toBe('error_expired');
    expect(oauthErrorKey('unknown or expired state')).toBe('error_expired');
    expect(oauthErrorKey('Authenticated account does not match target credential')).toBe(
      'error_wrong_account'
    );
    expect(oauthErrorKey('Failed to exchange authorization code for tokens')).toBe(
      'error_code_rejected'
    );
    expect(oauthErrorKey('Bad request')).toBe('error_refused');
    expect(oauthErrorKey('State code error')).toBe('callback_state_mismatch');
    expect(oauthErrorKey('disk full')).toBeNull();
  });

  const dialog = (state: object, account = true) =>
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
          account,
          onStart: () => {},
          onCancel: () => {},
          onCallbackChange: () => {},
          onCallbackSubmit: () => {},
          onViewAuthFiles: () => {},
          onClose: () => {},
        })
      )
    );

  test('the dialog leads through open, paste and result', () => {
    const steps = dialog({ status: 'waiting', url: 'https://claude.test/x', state: 'st-1' });
    expect(steps).toContain('Use the same account as this card');
    expect(steps).toContain('Paste the final address');
    expect(steps).toContain('localhost page that may not load');
    const done = dialog({ status: 'success' });
    expect(done).toContain('Authentication successful!');
    expect(done).toContain('Close');
    expect(done).not.toContain('View auth files');
  });
});

describe('sign-in polling on a phone', () => {
  const setup = () => {
    const tasks: Array<() => void> = [];
    const attempts = createOAuthAttempts({
      setTimeout: (callback) => tasks.push(callback),
      clearTimeout: () => {},
    });
    const step = async () => {
      tasks.shift()?.();
      await Bun.sleep(0);
    };
    return { attempts, step };
  };

  test('survives requests dropped while the owner was on the provider page', async () => {
    const { attempts, step } = setup();
    const outcomes = [new Error('Network Error'), new Error('Network Error'), 'ok'];
    const results: string[] = [];
    let errors = 0;
    attempts.begin('anthropic').poll(
      async () => {
        const next = outcomes.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      (result) => {
        results.push(result);
        return false;
      },
      () => (errors += 1),
      10,
      3
    );
    for (let index = 0; index < 3; index += 1) await step();
    expect(results).toEqual(['ok']);
    expect(errors).toBe(0);
  });

  test('still reports a hub that stays away', async () => {
    const { attempts, step } = setup();
    let errors = 0;
    attempts.begin('anthropic').poll(
      async () => {
        throw new Error('Network Error');
      },
      () => false,
      () => (errors += 1),
      10,
      2
    );
    for (let index = 0; index < 5; index += 1) await step();
    expect(errors).toBe(1);
  });
});

describe('toasts on a phone', () => {
  test('take their own space below the header controls', () => {
    const toast = readFileSync('src/components/common/NotificationContainer.module.scss', 'utf8');
    const layout = readFileSync('src/styles/layout.scss', 'utf8');
    expect(toast).toMatch(/max-width: \$breakpoint-mobile[\s\S]*top: var\(--header-height/);
    expect(layout).toContain('var(--toast-space, 0px)');
  });
});

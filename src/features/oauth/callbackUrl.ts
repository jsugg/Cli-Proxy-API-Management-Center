/**
 * 手动回调输入 → 提交给后端的 redirect_url。
 *
 * 只有 xAI 需要拼装：Grok 有时只在页面显示 code，此时用本次登录的 state
 * 拼回固定的回环地址。其余提供商原样提交（Devin 另有严格校验，见 devinOAuth.ts）。
 */

export const XAI_CALLBACK_URL = 'http://127.0.0.1:56121/callback';

// 只认 http(s)：`code: xyz` 这类页面展示文本也能被 URL 解析（`code:` 是合法 scheme）。
const isAbsoluteHttpUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const readQueryLikeCallbackInput = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const queryStart = trimmed.indexOf('?');
  const hashStart = trimmed.indexOf('#');
  const rawParams =
    queryStart >= 0
      ? trimmed.slice(queryStart + 1)
      : hashStart >= 0
        ? trimmed.slice(hashStart + 1)
        : trimmed;

  if (!/(^|[&#?])(code|state|error)=/i.test(rawParams)) return null;
  return new URLSearchParams(rawParams.replace(/^[?#]/, ''));
};

const extractDisplayedXaiCode = (value: string): string => {
  const trimmed = value.trim();
  const codeMatch = trimmed.match(/\bcode\s*[:=]\s*([^\s&]+)/i);
  return (codeMatch?.[1] ?? trimmed).trim();
};

const buildXaiCallbackUrl = (input: string, state?: string): string | null => {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (isAbsoluteHttpUrl(trimmed)) return trimmed;

  const params = readQueryLikeCallbackInput(trimmed);
  if (params) {
    const code = params.get('code')?.trim();
    const error = params.get('error')?.trim();
    const errorDescription = params.get('error_description')?.trim();
    const callbackState = params.get('state')?.trim() || state?.trim();
    if (!callbackState) return null;

    const callbackUrl = new URL(XAI_CALLBACK_URL);
    callbackUrl.searchParams.set('state', callbackState);
    if (code) callbackUrl.searchParams.set('code', code);
    if (error) callbackUrl.searchParams.set('error', error);
    if (errorDescription) callbackUrl.searchParams.set('error_description', errorDescription);
    return callbackUrl.toString();
  }

  const code = extractDisplayedXaiCode(trimmed);
  const callbackState = state?.trim();
  if (!code || !callbackState) return null;

  const callbackUrl = new URL(XAI_CALLBACK_URL);
  callbackUrl.searchParams.set('code', code);
  callbackUrl.searchParams.set('state', callbackState);
  return callbackUrl.toString();
};

const LOOPBACK_WITHOUT_SCHEME = /^(localhost|127\.0\.0\.1)[:/]/i;

/**
 * What a phone clipboard makes of the final address: whitespace, text around it, or the same
 * address twice in a row. Of several addresses, the one from this attempt wins. Input without an
 * address (a bare code) only loses its surrounding whitespace.
 */
export const cleanCallbackInput = (input: string, state?: string): string => {
  const trimmed = input.trim();
  const compact = trimmed.replace(/\s+/g, '');
  const start = compact.search(/https?:\/\//i);
  const text = LOOPBACK_WITHOUT_SCHEME.test(compact)
    ? `http://${compact}`
    : start >= 0
      ? compact.slice(start)
      : null;
  const queryStart = text?.indexOf('?') ?? -1;
  if (!text || queryStart < 0) return text ?? trimmed;
  // Split only on a repeat of this very address; its query may contain other URLs.
  const base = text.slice(0, queryStart);
  const bare = base.replace(/^https?:\/\//i, '');
  const addresses = text
    .split(text.includes(base, 1) ? base : bare)
    .filter((query) => query.startsWith('?'))
    .map((query) => `${base}${query.replace(/https?:\/\/$/i, '')}`);
  return (
    addresses.find((item) => new URL(item).searchParams.get('state') === state) ?? addresses[0]
  );
};

/** Locale key for what is wrong with a final address, or null when it can be submitted. */
export const checkCallbackUrl = (
  address: string,
  state?: string
): 'callback_invalid' | 'callback_state_mismatch' | null => {
  if (!isAbsoluteHttpUrl(address)) return 'callback_invalid';
  const params = new URL(address).searchParams;
  if (!params.get('state') || !(params.get('code') || params.get('error'))) {
    return 'callback_invalid';
  }
  return state && params.get('state') !== state ? 'callback_state_mismatch' : null;
};

export const resolveCallbackUrl = (
  provider: string,
  input: string,
  state?: string
): string | null => {
  if (provider !== 'xai') return input.trim();
  return buildXaiCallbackUrl(input, state);
};

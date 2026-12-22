import { isRuntimeOnlyAuthFile } from '@/features/authFiles/constants';
import type { AuthFileItem } from '@/types';
import { normalizeOAuthProviderKey } from '@/utils/providerKeys';
import { OAUTH_PROVIDERS, type BuiltInOAuthProviderCard } from './providers';

/** The login entry that can sign this credential in again; undefined when the panel has none. */
export function accountSignInCard(file: AuthFileItem): BuiltInOAuthProviderCard | undefined {
  if (isRuntimeOnlyAuthFile(file)) return undefined;
  const key = normalizeOAuthProviderKey(
    String(file['oauth_provider'] ?? file.provider ?? file.type ?? '')
  );
  return OAUTH_PROVIDERS.find((card) => card.id === (key === 'claude' ? 'anthropic' : key));
}

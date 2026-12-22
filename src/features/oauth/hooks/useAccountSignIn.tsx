import { useCallback, useState, type ReactNode } from 'react';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey, getQuotaDisplayLabel } from '@/utils/quota/identity';
import { accountSignInCard } from '../accountSignIn';
import { AccountSignInDialog } from '../components/AccountSignInDialog';

/** Sign-in from an account's card, for any page that lists accounts. */
export function useAccountSignIn(
  onSignedIn: (file: AuthFileItem) => void,
  labelForFile: (file: AuthFileItem) => string = getQuotaDisplayLabel
): {
  signInHandler: (file: AuthFileItem) => (() => void) | undefined;
  signInDialog: ReactNode;
} {
  // The target stays set after closing, so a sign-in under way can still finish.
  const [target, setTarget] = useState<{ file: AuthFileItem; open: boolean } | null>(null);
  const signInHandler = useCallback(
    (file: AuthFileItem) =>
      accountSignInCard(file) ? () => setTarget({ file, open: true }) : undefined,
    []
  );
  const card = target ? accountSignInCard(target.file) : undefined;
  return {
    signInHandler,
    signInDialog:
      target && card ? (
        <AccountSignInDialog
          key={getQuotaCacheKey(target.file)}
          card={card}
          fileName={target.file.name}
          accountLabel={labelForFile(target.file)}
          open={target.open}
          onClose={() => setTarget({ ...target, open: false })}
          onSignedIn={() => onSignedIn(target.file)}
        />
      ) : null,
  };
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  clearSignInSession,
  readSignInSession,
  type SignInSession,
} from '@/services/storage/signInSession';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey, getQuotaDisplayLabel } from '@/utils/quota/identity';
import { accountSignInCard } from '../accountSignIn';
import { AccountSignInDialog } from '../components/AccountSignInDialog';

/** Sign-in from an account's card, for any page that lists accounts. */
export function useAccountSignIn(
  files: readonly AuthFileItem[],
  onSignedIn: (file: AuthFileItem) => void,
  labelForFile: (file: AuthFileItem) => string = getQuotaDisplayLabel
): {
  signInHandler: (file: AuthFileItem) => (() => void) | undefined;
  signInDialog: ReactNode;
} {
  // The target stays set after closing, so a sign-in under way can still finish.
  const [target, setTarget] = useState<{
    file: AuthFileItem;
    open: boolean;
    resume?: SignInSession;
  } | null>(null);
  // The browser may have discarded this tab while the owner was on the provider's page.
  const resumeCheckedRef = useRef(false);
  useEffect(() => {
    if (resumeCheckedRef.current || files.length === 0) return;
    resumeCheckedRef.current = true;
    const resume = readSignInSession(Date.now());
    if (!resume) return;
    const file = files.find((item) => item.name === resume.name);
    if (file && accountSignInCard(file)?.id === resume.provider) {
      setTarget({ file, open: true, resume });
    } else {
      clearSignInSession();
    }
  }, [files]);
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
          resume={target.resume}
          open={target.open}
          onClose={() => setTarget({ ...target, open: false })}
          onSignedIn={() => onSignedIn(target.file)}
        />
      ) : null,
  };
}

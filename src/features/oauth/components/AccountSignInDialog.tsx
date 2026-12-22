import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '@/stores';
import {
  clearSignInSession,
  saveSignInSession,
  type SignInSession,
} from '@/services/storage/signInSession';
import { useOAuthFlows } from '../hooks/useOAuthFlows';
import { pendingSignIn } from '../pendingSignIn';
import {
  OAUTH_PROVIDERS,
  resolveThemedIcon,
  supportsManualCallback,
  type BuiltInOAuthProviderCard,
} from '../providers';
import { OAuthFlowDialog } from './OAuthFlowDialog';

export interface AccountSignInDialogProps {
  card: BuiltInOAuthProviderCard;
  /** Credential file to renew; the hub refuses a different account. */
  fileName: string;
  accountLabel: string;
  /** Session to return to after a reload, instead of opening a new one. */
  resume?: SignInSession;
  open: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

/** Renew one account's sign-in without leaving its card. Mount with a key per credential. */
export function AccountSignInDialog({
  card,
  fileName,
  accountLabel,
  resume,
  open,
  onClose,
  onSignedIn,
}: AccountSignInDialogProps) {
  const { t } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const flows = useOAuthFlows({
    providerCards: OAUTH_PROVIDERS,
    isFocused: () => open,
    targetName: fileName,
    onCompleted: onSignedIn,
  });
  const state = flows.states[card.id] ?? {};
  // Opening is the request to sign in: start at once, and again when reopened after success.
  const startRef = useRef(() => {});
  useEffect(() => {
    startRef.current = () => {
      if (state.status) return;
      if (resume) flows.resumeAuth(card.id, resume.state);
      else void flows.startAuth(card.id);
    };
  });
  useEffect(() => {
    if (open) startRef.current();
  }, [open]);

  const pending = pendingSignIn(open, state);
  const startedRef = useRef(resume);
  useEffect(() => {
    if (pending === undefined) return;
    if (pending === null) {
      clearSignInSession();
      return;
    }
    if (startedRef.current?.state !== pending) {
      startedRef.current = {
        state: pending,
        provider: card.id,
        name: fileName,
        startedAt: Date.now(),
      };
    }
    saveSignInSession(startedRef.current);
  }, [card.id, fileName, pending]);

  return (
    <OAuthFlowDialog
      open={open}
      providerId={card.id}
      heading={{
        title: t('auth_login.account_title'),
        caption: accountLabel,
        icon: resolveThemedIcon(card.icon, resolvedTheme),
      }}
      state={state}
      text={(suffix) => flows.providerText(card.id, suffix)}
      supportsCallback={supportsManualCallback(card)}
      account
      onStart={() => void flows.startAuth(card.id)}
      onCancel={() => void flows.cancelAuth(card.id)}
      onCallbackChange={(value) => flows.setCallbackInput(card.id, value)}
      onCallbackSubmit={() => void flows.submitCallback(card.id)}
      onViewAuthFiles={onClose}
      onClose={() => {
        flows.dismissSuccess(card.id);
        onClose();
      }}
    />
  );
}

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '@/stores';
import { useOAuthFlows } from '../hooks/useOAuthFlows';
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
  open: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

/** Renew one account's sign-in without leaving its card. Mount with a key per credential. */
export function AccountSignInDialog({
  card,
  fileName,
  accountLabel,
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
      if (!state.status) void flows.startAuth(card.id);
    };
  });
  useEffect(() => {
    if (open) startRef.current();
  }, [open]);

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

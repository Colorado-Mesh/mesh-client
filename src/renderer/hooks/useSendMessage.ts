import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useToast } from '../components/Toast';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { RETICULUM_NO_PROPAGATION_TOAST_DURATION_MS } from '../lib/timeConstants';
import type { IdentityId } from '../lib/types';

/**
 * Chat's send function for one identity: {@link sendChatOnIdentity}, with Reticulum delivery
 * problems shown as toasts. Returns the provisional store id, or undefined when nothing was sent.
 */
export function useSendMessage(
  identityId: IdentityId | null,
  onOpenPropagationSettings?: () => void,
): (
  text: string,
  channelIndex: number,
  destination?: number,
  replyTo?: string,
  retryOfStoreId?: string,
) => string | null | undefined {
  const { addToast } = useToast();
  const { t } = useTranslation();
  return useCallback(
    (
      text: string,
      channelIndex: number,
      destination?: number,
      replyTo?: string,
      retryOfStoreId?: string,
    ) => {
      if (!identityId) return;
      return sendChatOnIdentity(
        identityId,
        { text, channelIndex, destination, replyTo, retryOfStoreId },
        {
          onNoPropagationNode: () => {
            if (onOpenPropagationSettings) {
              addToast(
                t('chatPanel.reticulumNoPropagationNode'),
                'error',
                RETICULUM_NO_PROPAGATION_TOAST_DURATION_MS,
                {
                  action: {
                    label: t('reticulumPropagation.notice.openSettings'),
                    onClick: onOpenPropagationSettings,
                  },
                },
              );
            } else {
              addToast(t('chatPanel.reticulumNoPropagationNode'), 'error');
            }
          },
          onMissingLxmfDelivery: () => {
            addToast(t('chatPanel.reticulumChatNeedsLxmfDelivery'), 'error');
          },
        },
      );
    },
    [identityId, addToast, t, onOpenPropagationSettings],
  );
}

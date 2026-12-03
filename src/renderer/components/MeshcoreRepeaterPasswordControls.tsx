import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  forgetMeshcoreRepeaterSavedSecret,
  getMeshcoreRepeaterSavedSecretsSummary,
} from '@/renderer/lib/meshcoreRepeaterSavedSecrets';
import { touch } from '@/shared/touch';

export interface MeshcoreRepeaterPasswordControlsProps {
  nodeId: number;
  nodeName: string;
  secretsEpoch: number;
  onPromptPassword: (
    nodeId: number,
    repeaterName: string,
  ) => Promise<{ ok: boolean; saved?: boolean }>;
  /** v1.19 read-only password (telemetry/status/push; never CLI). */
  onPromptReadOnlyPassword: (
    nodeId: number,
    repeaterName: string,
  ) => Promise<{ ok: boolean; saved?: boolean }>;
  onSecretsChanged: () => void;
  onStatusMessage: (message: string | null) => void;
}

export function MeshcoreRepeaterPasswordControls({
  nodeId,
  nodeName,
  secretsEpoch,
  onPromptPassword,
  onPromptReadOnlyPassword,
  onSecretsChanged,
  onStatusMessage,
}: MeshcoreRepeaterPasswordControlsProps) {
  const { t } = useTranslation();
  touch(secretsEpoch);
  const summary = getMeshcoreRepeaterSavedSecretsSummary(nodeId);

  return (
    <div className="border-ink-700 bg-ink-950/40 mt-3 space-y-2 rounded-lg border p-3 text-xs">
      {summary.hasCredential ? (
        <p className="text-ink-400 flex items-center gap-1.5">
          <span className="text-sky-400" aria-hidden>
            🔑
          </span>
          {t('repeatersPanel.passwordSavedIndicator')}
        </p>
      ) : null}
      {summary.hasReadOnlyCredential ? (
        <p className="text-ink-400 flex items-center gap-1.5">
          <span className="text-sky-400" aria-hidden>
            👁️
          </span>
          {t('repeatersPanel.readOnlyPasswordSavedIndicator')}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            void onPromptPassword(nodeId, nodeName)
              .then((auth) => {
                if (auth.ok && auth.saved) {
                  onSecretsChanged();
                  onStatusMessage(t('repeatersPanel.passwordSaved'));
                }
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL0461 [MeshcoreRepeaterPasswordControls] prompt password ' +
                    errLikeToLogString(e),
                );
              });
          }}
          className="border-ink-600 bg-ink-800 text-ink-200 hover:bg-ink-700 rounded border px-2 py-1 text-xs"
          aria-label={
            summary.hasCredential
              ? t('repeatersPanel.changePassword')
              : t('repeatersPanel.savePassword')
          }
        >
          {summary.hasCredential
            ? t('repeatersPanel.changePassword')
            : t('repeatersPanel.savePassword')}
        </button>
        <button
          type="button"
          onClick={() => {
            void onPromptReadOnlyPassword(nodeId, nodeName)
              .then((auth) => {
                if (auth.ok && auth.saved) {
                  onSecretsChanged();
                  onStatusMessage(t('repeatersPanel.readOnlyPasswordSaved'));
                }
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL1562 [MeshcoreRepeaterPasswordControls] prompt read-only password ' +
                    errLikeToLogString(e),
                );
              });
          }}
          className="border-ink-600 bg-ink-800 text-ink-200 hover:bg-ink-700 rounded border px-2 py-1 text-xs"
          aria-label={
            summary.hasReadOnlyCredential
              ? t('repeatersPanel.changeReadOnlyPassword')
              : t('repeatersPanel.saveReadOnlyPassword')
          }
        >
          {summary.hasReadOnlyCredential
            ? t('repeatersPanel.changeReadOnlyPassword')
            : t('repeatersPanel.saveReadOnlyPassword')}
        </button>
        {summary.hasCredential || summary.hasReadOnlyCredential ? (
          <button
            type="button"
            onClick={() => {
              void forgetMeshcoreRepeaterSavedSecret(nodeId)
                .then(() => {
                  onSecretsChanged();
                  onStatusMessage(t('repeatersPanel.passwordForgotten'));
                })
                .catch((e: unknown) => {
                  console.warn(
                    'mcL0462 [MeshcoreRepeaterPasswordControls] forget password ' +
                      errLikeToLogString(e),
                  );
                });
            }}
            className="rounded border border-red-900/50 bg-red-950/40 px-2 py-1 text-xs text-red-300 hover:bg-red-900/30"
            aria-label={t('repeatersPanel.forgetPasswordAria')}
          >
            {t('repeatersPanel.forgetPassword')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function MeshcoreRepeaterSavedPasswordIndicator() {
  const { t } = useTranslation();
  return (
    <span
      className="text-sky-400/90"
      title={t('repeatersPanel.passwordSavedIndicator')}
      aria-label={t('repeatersPanel.passwordSavedIndicator')}
    >
      🔑
    </span>
  );
}

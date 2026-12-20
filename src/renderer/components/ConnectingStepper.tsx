import { useTranslation } from 'react-i18next';

import { buildConnectStepper, type ConnectStageId } from '@/renderer/lib/connectStages';
import type { Translate } from '@/renderer/lib/translateTypes';

function stageLabel(id: ConnectStageId, t: Translate): string {
  switch (id) {
    case 'scanning':
      return t('connectionPanel.stepper.scanning');
    case 'connecting':
      return t('connectionPanel.stepper.connecting');
    case 'pairing':
      return t('connectionPanel.stepper.pairing');
    case 'configuring':
      return t('connectionPanel.stepper.configuring');
  }
}

/** Ordered connect sub-stages (scan → link → pair → configure) so a stall shows where it stopped. */
export function ConnectingStepper({ activeStage }: { activeStage: ConnectStageId | null }) {
  const { t } = useTranslation();
  const steps = buildConnectStepper(activeStage);
  return (
    <ol
      aria-label={t('connectionPanel.stepper.aria')}
      className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1"
    >
      {steps.map((step, index) => {
        const label = stageLabel(step.id, t);
        return (
          <li
            key={step.id}
            aria-current={step.status === 'active' ? 'step' : undefined}
            className={
              step.status === 'active'
                ? 'text-bright-green text-label flex items-center gap-1.5 font-semibold'
                : step.status === 'done'
                  ? 'text-ink-300 text-label flex items-center gap-1.5'
                  : 'text-ink-400 text-label flex items-center gap-1.5'
            }
          >
            <span
              aria-hidden="true"
              className={
                step.status === 'active'
                  ? 'bg-bright-green h-2 w-2 rounded-full'
                  : step.status === 'done'
                    ? 'bg-ink-300 h-2 w-2 rounded-full'
                    : 'border-ink-500 h-2 w-2 rounded-full border'
              }
            />
            <span>
              {step.status === 'done' ? (
                <span className="sr-only">{t('connectionPanel.stepper.done')} </span>
              ) : null}
              {label}
            </span>
            {index < steps.length - 1 ? (
              <span aria-hidden="true" className="text-muted ml-1">
                ›
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

import { useTranslation } from 'react-i18next';

import type { MeshProtocol } from '@/shared/meshProtocol';

import { actionForFinding, type TroubleshooterFinding } from '../lib/connectionTroubleshooter';
import {
  TROUBLESHOOTER_ACTION_LABEL_KEYS,
  type TroubleshooterActionHandlers,
} from '../lib/connectionTroubleshooterActions';
import { buttonClassName } from './ui/Button';

/** One-click fix for a finding. Renders only when a handler is registered for its action. */
export function ConnectionFindingAction({
  finding,
  protocol,
  actions,
  onRun,
}: {
  finding: TroubleshooterFinding;
  protocol: MeshProtocol;
  actions: TroubleshooterActionHandlers;
  onRun: () => void;
}) {
  const { t } = useTranslation();
  const id = actionForFinding(finding, protocol);
  if (!id || !actions[id]) return null;
  const label = t(TROUBLESHOOTER_ACTION_LABEL_KEYS[id]);
  return (
    <button
      type="button"
      className={`${buttonClassName('secondary')} mt-2`}
      onClick={onRun}
      aria-label={label}
    >
      {label}
    </button>
  );
}

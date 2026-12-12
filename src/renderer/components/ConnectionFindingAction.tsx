import { useTranslation } from 'react-i18next';

import { getHelpTopic, helpTopicIdFromCause } from '@/shared/helpTopics';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { actionForFinding, type TroubleshooterFinding } from '../lib/connectionTroubleshooter';
import {
  TROUBLESHOOTER_ACTION_LABEL_KEYS,
  type TroubleshooterActionHandlers,
} from '../lib/connectionTroubleshooterActions';
import { HelpTopicDocsLink } from './HelpTopicDocsLink';
import { buttonClassName } from './ui/Button';

/**
 * One-click fix (when a handler is registered) plus Known solution docs link when mapped.
 */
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
  const handler = id ? actions[id] : undefined;
  const topicId = helpTopicIdFromCause(finding.id);
  const hasDocs = getHelpTopic(topicId) !== undefined;

  if (!handler && !hasDocs) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      {id && handler ? (
        <button
          type="button"
          className={buttonClassName('secondary')}
          onClick={onRun}
          aria-label={t(TROUBLESHOOTER_ACTION_LABEL_KEYS[id])}
        >
          {t(TROUBLESHOOTER_ACTION_LABEL_KEYS[id])}
        </button>
      ) : null}
      <HelpTopicDocsLink topicId={topicId} />
    </div>
  );
}

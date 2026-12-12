import { useTranslation } from 'react-i18next';

import { requestOpenTroubleshoot } from '@/renderer/lib/openTroubleshootRequest';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { HelpTopicDocsLink } from './HelpTopicDocsLink';
import { buttonClassName } from './ui/Button';

/** Known solution + Troubleshoot controls for connection error notices. */
export function ConnectionErrorHelpBar({
  helpTopicId,
  protocol,
}: {
  helpTopicId: string | null | undefined;
  protocol: MeshProtocol;
}) {
  const { t } = useTranslation();
  if (!helpTopicId) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <HelpTopicDocsLink topicId={helpTopicId} />
      <button
        type="button"
        className={buttonClassName('ghost')}
        aria-label={t('help.toastTroubleshoot')}
        onClick={() => {
          requestOpenTroubleshoot({ topicId: helpTopicId, tab: 'now', protocol });
        }}
      >
        {t('help.toastTroubleshoot')}
      </button>
    </div>
  );
}

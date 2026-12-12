import { useTranslation } from 'react-i18next';

import { helpTopicDocsUrl } from '@/shared/helpTopics';

import { DocsSiteLink } from './ui/DocsSiteLink';

export interface HelpTopicDocsLinkProps {
  topicId: string;
  className?: string;
}

/** Docs deep link for a mapped help topic; renders nothing when unmapped. */
export function HelpTopicDocsLink({ topicId, className }: HelpTopicDocsLinkProps) {
  const { t } = useTranslation();
  const href = helpTopicDocsUrl(topicId);
  if (!href) return null;
  return (
    <DocsSiteLink
      href={href}
      labelKey="help.knownSolution"
      aria-label={t('help.knownSolution')}
      className={className}
    />
  );
}

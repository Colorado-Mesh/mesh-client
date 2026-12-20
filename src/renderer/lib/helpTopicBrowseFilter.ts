import type { Translate } from '@/renderer/lib/translateTypes';
import type { HelpTopicDefinition } from '@/shared/helpTopics';
import { HELP_TOPIC_SYMPTOMS } from '@/shared/helpTopicSymptoms';

import { TROUBLESHOOTER_CAUSE_COPY, type TroubleshooterCauseId } from './connectionTroubleshooter';
import { asAppTranslationKey } from './i18nKeys';
import {
  LOG_ANALYZER_CATEGORY_LABEL_KEYS,
  resolveLogAnalyzerRecommendationKey,
} from './logAnalyzerI18n';

export type HelpTopicTitleFn = (id: string) => string;
export type HelpTopicTranslateFn = Translate;

/** Collect searchable strings for a help topic (id, title, symptoms, advice). */
export function helpTopicSearchHaystack(
  topic: HelpTopicDefinition,
  titleOf: HelpTopicTitleFn,
  t: HelpTopicTranslateFn,
): string {
  const parts: string[] = [topic.id, titleOf(topic.id)];
  const symptoms = HELP_TOPIC_SYMPTOMS[topic.id];
  if (symptoms) parts.push(...symptoms);

  if (topic.id.startsWith('log:')) {
    const cat = topic.id.slice(4);
    const labelKey = LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat];
    if (labelKey) parts.push(t(asAppTranslationKey(labelKey)));
    parts.push(t(asAppTranslationKey(resolveLogAnalyzerRecommendationKey(cat))));
  } else if (Object.hasOwn(TROUBLESHOOTER_CAUSE_COPY, topic.id)) {
    const copy = TROUBLESHOOTER_CAUSE_COPY[topic.id as TroubleshooterCauseId];
    parts.push(t(asAppTranslationKey(copy.titleKey)), t(asAppTranslationKey(copy.fixKey)));
  }

  return parts.join('\n').toLowerCase();
}

/** Filter help topics by browse query (substring over haystack). */
export function filterHelpTopicsByBrowseQuery(
  topics: readonly HelpTopicDefinition[],
  browseQuery: string,
  titleOf: HelpTopicTitleFn,
  t: HelpTopicTranslateFn,
  focusTopicId?: string | null,
): HelpTopicDefinition[] {
  const q = browseQuery.trim().toLowerCase();
  return topics.filter((topic) => {
    if (focusTopicId && topic.id === focusTopicId) return true;
    if (!q) return true;
    return helpTopicSearchHaystack(topic, titleOf, t).includes(q);
  });
}

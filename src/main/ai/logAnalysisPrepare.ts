import type { AiSummaryMessage, AiSummaryRequest } from '../../shared/ai-types';
import {
  buildAiLogAnalysisPrompt,
  isEmptyLogAnalysisFindings,
} from '../../shared/aiLogAnalysisPrompt';
import { preferredDocsAnchorsFromFindingSenders } from '../../shared/helpTopics';
import { redactMeshcomSecretsInText } from '../../shared/meshcomCommandSecrets';
import { redactMeshcoreCliSecretsInText } from '../../shared/meshcoreCliSecrets';
import { logCaughtDebug } from '../caughtDebugLog';
import { fetchLogDocsForAnalysis, LogDocsUnavailableError } from './fetchLogDocs';

function redactLogAnalysisText(value: string): string {
  return redactMeshcomSecretsInText(redactMeshcoreCliSecretsInText(value));
}

export interface LogAnalysisPromptBudget {
  maxChars: number;
  maxPromptBytes: number;
}

export type PreparedLogAnalysisPrompt =
  | { ok: true; prompt: ReturnType<typeof buildAiLogAnalysisPrompt> }
  | { ok: false; reason: 'docsUnavailable' | 'noFindings' };

/**
 * Sibling-entry helper: fetch allowlisted docs, select excerpts, build the log prompt.
 * Kept out of measured main `index.js` via `ai-summarize-prompt-prepare.js`.
 */
export async function prepareLogAnalysisPrompt(
  request: Pick<AiSummaryRequest, 'conversationLabel' | 'protocol' | 'locale' | 'messages'>,
  budget: LogAnalysisPromptBudget,
  isOnline: () => boolean,
): Promise<PreparedLogAnalysisPrompt> {
  if (isEmptyLogAnalysisFindings(request.messages)) {
    return { ok: false, reason: 'noFindings' };
  }
  const messages = request.messages.map((message) => ({
    ...message,
    sender: redactLogAnalysisText(message.sender),
    body: redactLogAnalysisText(message.body),
  }));
  const docsBudget = Math.max(512, Math.floor(budget.maxPromptBytes * 0.45));
  const findingHints = messages.flatMap((message: AiSummaryMessage) => [
    message.sender,
    message.body,
  ]);
  const preferred = preferredDocsAnchorsFromFindingSenders(messages.map((m) => m.sender));
  try {
    const docs = await fetchLogDocsForAnalysis(
      request.protocol,
      findingHints,
      docsBudget,
      { isOnline },
      preferred.map((p) => ({
        anchor: p.anchor,
        docsPage: p.docsPage,
        docsUrl: p.docsUrl,
      })),
      preferred.map((p) => p.docsUrl),
    );
    return {
      ok: true,
      prompt: buildAiLogAnalysisPrompt({
        conversationLabel: request.conversationLabel,
        protocol: request.protocol,
        locale: request.locale,
        messages,
        maxChars: budget.maxChars,
        maxPromptBytes: budget.maxPromptBytes,
        docsText: docs.docsText,
        docsUrl: docs.primaryDocsUrl,
        docsUrls: preferred.map((p) => p.docsUrl),
      }),
    };
  } catch (error: unknown) {
    if (!(error instanceof LogDocsUnavailableError)) {
      logCaughtDebug('[main/ai/logAnalysisPrepare] docs fetch failed', error);
    }
    return { ok: false, reason: 'docsUnavailable' };
  }
}

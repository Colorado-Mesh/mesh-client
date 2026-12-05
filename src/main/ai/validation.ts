import {
  AI_MAX_FOLLOW_UP_ANSWER_CHARS,
  AI_MAX_FOLLOW_UP_QUESTION_CHARS,
  AI_MAX_FOLLOW_UP_SUMMARY_CHARS,
  AI_MAX_FOLLOW_UP_TURNS,
  AI_MAX_MAX_COLLECTED_MESSAGES,
  AI_MAX_MESSAGES,
  AI_MAX_TIMEOUT_SECONDS,
  AI_MAX_TOTAL_CHARS,
  AI_MIN_MAX_COLLECTED_MESSAGES,
  AI_MIN_TIMEOUT_SECONDS,
  type AiEndpointConfig,
  type AiFollowUpContextKind,
  type AiSummaryFollowUp,
  type AiSummaryPassMode,
  type AiSummaryRequest,
} from '../../shared/ai-types';
import { redactMeshcomSecretsInText } from '../../shared/meshcomCommandSecrets';
import { redactMeshcoreCliSecretsInText } from '../../shared/meshcoreCliSecrets';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, cap: number): value is string =>
  typeof value === 'string' && value.length <= cap;
const PASS_MODES: AiSummaryPassMode[] = ['map', 'reduce', 'final'];
const CONTEXT_KINDS: AiFollowUpContextKind[] = ['transcript', 'digests', 'none'];
const CHAT_PROTOCOLS = new Set(['meshtastic', 'meshcore', 'reticulum', 'meshcom']);
const LOG_PROTOCOLS = new Set(['meshtastic', 'meshcore', 'reticulum', 'meshcom']);
const CHAT_SURFACES = new Set(['channel', 'dm', 'room', 'rrc']);

/** Strip nonprinting controls from untrusted / user-authored AI text. */
export const stripNonprinting = (value: string): string =>
  // eslint-disable-next-line no-control-regex -- strip nonprinting controls from untrusted text
  value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

/** Same secret scrub as the support bundle, applied before a log is sent to a model. */
function redactLogAnalysisText(value: string): string {
  return redactMeshcomSecretsInText(redactMeshcoreCliSecretsInText(value));
}

export function validateAiConfig(value: unknown): AiEndpointConfig {
  if (
    !record(value) ||
    typeof value.engine !== 'string' ||
    !['os', 'bundled', 'local', 'remote'].includes(value.engine)
  )
    throw new Error('Invalid AI engine');
  if (value.engine === 'local' || value.engine === 'remote') {
    if (
      typeof value.wireFormat !== 'string' ||
      !['openai', 'anthropic', 'gemini', 'ollama'].includes(value.wireFormat) ||
      !text(value.baseUrl, 2048) ||
      !text(value.model, 256)
    )
      throw new Error('Invalid AI endpoint configuration');
  }
  if (
    (value.timeoutSeconds !== undefined &&
      (typeof value.timeoutSeconds !== 'number' ||
        !Number.isInteger(value.timeoutSeconds) ||
        value.timeoutSeconds < AI_MIN_TIMEOUT_SECONDS ||
        value.timeoutSeconds > AI_MAX_TIMEOUT_SECONDS)) ||
    (value.maxCollectedMessages !== undefined &&
      (typeof value.maxCollectedMessages !== 'number' ||
        !Number.isInteger(value.maxCollectedMessages) ||
        value.maxCollectedMessages < AI_MIN_MAX_COLLECTED_MESSAGES ||
        value.maxCollectedMessages > AI_MAX_MAX_COLLECTED_MESSAGES)) ||
    (value.apiKey !== undefined && !text(value.apiKey, 4096)) ||
    (value.allowRemote !== undefined && typeof value.allowRemote !== 'boolean') ||
    (value.localModelId != null && !text(value.localModelId, 128))
  )
    throw new Error('Invalid AI configuration');
  const endpoint = value.engine === 'local' || value.engine === 'remote';
  return {
    engine: value.engine as AiEndpointConfig['engine'],
    ...(value.timeoutSeconds !== undefined ? { timeoutSeconds: value.timeoutSeconds } : {}),
    ...(value.maxCollectedMessages !== undefined
      ? { maxCollectedMessages: value.maxCollectedMessages }
      : {}),
    ...(endpoint
      ? {
          wireFormat: value.wireFormat as AiEndpointConfig['wireFormat'],
          baseUrl: value.baseUrl as string,
          model: value.model as string,
          ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
          ...(value.allowRemote !== undefined ? { allowRemote: value.allowRemote } : {}),
        }
      : {}),
    ...(value.localModelId !== undefined ? { localModelId: value.localModelId } : {}),
  };
}

/** Validate and sanitize a follow-up payload; rejects jobId / non-final mode at the caller. */
function validateFollowUp(value: unknown): AiSummaryFollowUp {
  if (
    !record(value) ||
    !text(value.question, AI_MAX_FOLLOW_UP_QUESTION_CHARS) ||
    !value.question.trim() ||
    !text(value.summary, AI_MAX_FOLLOW_UP_SUMMARY_CHARS) ||
    !Array.isArray(value.turns) ||
    value.turns.length > AI_MAX_FOLLOW_UP_TURNS ||
    typeof value.contextKind !== 'string' ||
    !CONTEXT_KINDS.includes(value.contextKind as AiFollowUpContextKind)
  )
    throw new Error('Invalid AI follow-up');
  const turns = value.turns.map((turn: unknown) => {
    if (
      !record(turn) ||
      !text(turn.question, AI_MAX_FOLLOW_UP_QUESTION_CHARS) ||
      !text(turn.answer, AI_MAX_FOLLOW_UP_ANSWER_CHARS)
    )
      throw new Error('Invalid AI follow-up');
    return {
      question: stripNonprinting(turn.question),
      answer: stripNonprinting(turn.answer),
    };
  });
  return {
    question: stripNonprinting(value.question),
    summary: stripNonprinting(value.summary),
    turns,
    contextKind: value.contextKind as AiFollowUpContextKind,
  };
}

export function validateAiRequest(value: unknown): AiSummaryRequest {
  if (
    !record(value) ||
    !text(value.requestId, 128) ||
    !value.requestId ||
    !text(value.conversationLabel, 256) ||
    !text(value.locale, 64) ||
    typeof value.protocol !== 'string' ||
    typeof value.surface !== 'string' ||
    !record(value.scope) ||
    typeof value.scope.kind !== 'string' ||
    !['unread', 'loaded', 'hours'].includes(value.scope.kind)
  )
    throw new Error('Invalid AI summary request');
  const isLog = value.surface === 'log';
  if (isLog) {
    if (!LOG_PROTOCOLS.has(value.protocol)) throw new Error('Invalid AI summary request');
  } else if (!CHAT_SURFACES.has(value.surface) || !CHAT_PROTOCOLS.has(value.protocol)) {
    throw new Error('Invalid AI summary request');
  }
  if (
    value.scope.kind === 'hours' &&
    (typeof value.scope.hours !== 'number' ||
      !Number.isFinite(value.scope.hours) ||
      value.scope.hours <= 0 ||
      value.scope.hours > 8760)
  )
    throw new Error('Invalid AI hours');
  if (
    (value.jobId !== undefined && (!text(value.jobId, 128) || !value.jobId)) ||
    (value.mode !== undefined &&
      (typeof value.mode !== 'string' || !PASS_MODES.includes(value.mode as AiSummaryPassMode)))
  )
    throw new Error('Invalid AI summary request');

  let followUp: AiSummaryFollowUp | undefined;
  if (value.followUp !== undefined) {
    if (isLog) throw new Error('Invalid AI summary request');
    followUp = validateFollowUp(value.followUp);
    if (value.jobId !== undefined || (value.mode !== undefined && value.mode !== 'final'))
      throw new Error('Invalid AI follow-up');
  }
  if (
    isLog &&
    (value.jobId !== undefined || (value.mode !== undefined && value.mode !== 'final'))
  ) {
    throw new Error('Invalid AI summary request');
  }

  if (!Array.isArray(value.messages) || value.messages.length > AI_MAX_MESSAGES)
    throw new Error('Invalid AI messages');
  let chars = 0;
  const messages = value.messages.map((message: unknown) => {
    if (
      !record(message) ||
      !text(message.body, AI_MAX_TOTAL_CHARS) ||
      !text(message.sender, 120) ||
      typeof message.at !== 'number' ||
      !Number.isFinite(message.at) ||
      message.at < 0 ||
      message.at > 8.64e15
    )
      throw new Error('Invalid AI message');
    chars += message.body.length;
    if (chars > AI_MAX_TOTAL_CHARS) throw new Error('Invalid AI message size');
    const body = stripNonprinting(message.body);
    return {
      at: message.at,
      sender: isLog ? redactLogAnalysisText(stripNonprinting(message.sender)) : message.sender,
      body: isLog ? redactLogAnalysisText(body) : body,
    };
  });
  return {
    ...(value as unknown as AiSummaryRequest),
    messages,
    ...(value.jobId !== undefined ? { jobId: value.jobId } : {}),
    ...(value.mode !== undefined ? { mode: value.mode as AiSummaryPassMode } : {}),
    ...(followUp ? { followUp } : {}),
  };
}

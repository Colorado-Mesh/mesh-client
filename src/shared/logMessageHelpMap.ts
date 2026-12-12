/**
 * Curated overlays for `mcL####` → help topic / Analyze category.
 * Unmapped ids still appear in the generated docs catalog with call-site notes only.
 * Consumed by `scripts/generate-log-message-codes.mjs` (text parse); keep the
 * `LOG_MESSAGE_HELP_MAP` identifier and object shape stable.
 */
// fallow-ignore-next-line unused-type -- registry shape for generator + future TS lookups
export interface LogMessageHelpOverlay {
  /** Help-topic id (`cause`, `log:category`, or symptom id). */
  helpTopicId?: string;
  /** Analyze category id without `log:` prefix. */
  logCategory?: string;
  /** Optional one-line maintainer note (not user-facing prose). */
  note?: string;
}

// fallow-ignore-next-line unused-export -- parsed by generate-log-message-codes.mjs
export const LOG_MESSAGE_HELP_MAP: Readonly<Partial<Record<string, LogMessageHelpOverlay>>> =
  Object.freeze({
    mcL0762: {
      helpTopicId: 'log:rf-auto-connect',
      logCategory: 'rf-auto-connect',
      note: 'RF auto-connect timeout',
    },
    mcL0962: {
      helpTopicId: 'log:transport-loss',
      logCategory: 'transport-loss',
      note: 'meshtasticTransportLoss serial link lost',
    },
    mcL1131: {
      helpTopicId: 'log:transport-loss',
      logCategory: 'transport-loss',
      note: 'serialDeliveryHealth transport-loss',
    },
    mcL1524: {
      note: 'beacon handlers failed to load (live packet map)',
    },
    mcL1552: {
      note: 'wardrive handlers failed to load during clear-all',
    },
  });

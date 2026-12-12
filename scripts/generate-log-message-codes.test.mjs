import { describe, expect, it } from 'vitest';

import {
  escapeMarkdownTableCell,
  formatLogMessageCodesMarkdown,
  parseLogMessageHelpMap,
  parseLogMessageIdsRegistry,
} from './generate-log-message-codes.mjs';

describe('generate-log-message-codes', () => {
  it('parses registry entries', () => {
    const ids = parseLogMessageIdsRegistry(`
export const LOG_MESSAGE_IDS = {
  mcL0762: 'auto-connect timed out',
  mcL0962: 'transport loss',
};
`);
    expect(ids).toEqual({
      mcL0762: 'auto-connect timed out',
      mcL0962: 'transport loss',
    });
  });

  it('parses double-quoted registry notes from backfill output', () => {
    const ids = parseLogMessageIdsRegistry(`
export const LOG_MESSAGE_IDS = {
  mcL0003: "src/main/index.ts:417",
  mcL0004: "note with \\"quotes\\" and pipe |",
};
`);
    expect(ids.mcL0003).toBe('src/main/index.ts:417');
    expect(ids.mcL0004).toBe('note with "quotes" and pipe |');
  });

  it('parses help map overlays', () => {
    const map = parseLogMessageHelpMap(`
export const LOG_MESSAGE_HELP_MAP = {
  mcL0762: {
    helpTopicId: 'log:rf-auto-connect',
    logCategory: 'rf-auto-connect',
    note: 'RF auto-connect timeout',
  },
};
`);
    expect(map.mcL0762).toEqual({
      helpTopicId: 'log:rf-auto-connect',
      logCategory: 'rf-auto-connect',
      note: 'RF auto-connect timeout',
    });
  });

  it('escapes backslashes and pipes in table cells', () => {
    expect(escapeMarkdownTableCell('a|b')).toBe('a\\|b');
    expect(escapeMarkdownTableCell(String.raw`x\y|z`)).toBe(String.raw`x\\y\|z`);
  });

  it('formats mapped and full tables', () => {
    const md = formatLogMessageCodesMarkdown(
      { mcL0001: 'owner.a', mcL0762: 'owner.b' },
      {
        mcL0762: {
          helpTopicId: 'log:rf-auto-connect',
          logCategory: 'rf-auto-connect',
          note: 'timeout',
        },
      },
    );
    expect(md).toContain('| `mcL0762` | `log:rf-auto-connect` | timeout |');
    expect(md).toContain('| `mcL0001` | owner.a |');
    expect(md).toContain('auto-generated');
  });
});

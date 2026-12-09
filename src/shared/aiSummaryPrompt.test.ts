import { describe, expect, it } from 'vitest';

import { buildAiSummaryPrompt, selectContextLines } from './aiSummaryPrompt';

describe('aiSummaryPrompt duplicate message handling (CHAT-32)', () => {
  it('preserves identical (at, sender, body) rows in selectContextLines without false truncation', () => {
    const duplicateRows = [
      { at: 1_700_000_000_000, sender: 'Alice', body: 'test' },
      { at: 1_700_000_000_000, sender: 'Alice', body: 'test' },
    ];
    const selected = selectContextLines(duplicateRows, {
      digests: false,
      maxChars: 10_000,
      maxBytes: 10_000,
      reservedBytes: 100,
      timeZone: 'UTC',
    });
    expect(selected.lines).toHaveLength(2);
    expect(selected.truncated).toBe(false);
  });

  it('preserves identical rows in buildAiSummaryPrompt with included === 2 and truncated === false', () => {
    const duplicateRows = [
      { at: 1_700_000_000_000, sender: 'Bot1', body: 'ACK' },
      { at: 1_700_000_000_000, sender: 'Bot1', body: 'ACK' },
    ];
    const prompt = buildAiSummaryPrompt(
      {
        conversationLabel: '#general',
        protocol: 'meshcore',
        surface: 'channel',
        locale: 'en',
        messages: duplicateRows,
        maxChars: 10_000,
        maxPromptBytes: 10_000,
      },
      'UTC',
    );
    expect(prompt.included).toBe(2);
    expect(prompt.truncated).toBe(false);
    expect(prompt.user.match(/"Bot1": "ACK"/g)).toHaveLength(2);
  });

  it('preserves multiplicity for priority-matched duplicate rows in selectContextLines', () => {
    const duplicateRows = [
      { at: 1_700_000_000_000, sender: 'Alice', body: 'repeater offline' },
      { at: 1_700_000_000_000, sender: 'Alice', body: 'repeater offline' },
      { at: 1_700_000_005_000, sender: 'Bob', body: 'copy that' },
    ];
    const selected = selectContextLines(duplicateRows, {
      digests: false,
      maxChars: 10_000,
      maxBytes: 10_000,
      reservedBytes: 100,
      timeZone: 'UTC',
      priority: (m) => m.body.includes('repeater'),
    });
    expect(selected.lines).toHaveLength(3);
    expect(selected.truncated).toBe(false);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAT_WATERMARK_AUDIT_MAX_ENTRIES,
  getChatWatermarkAuditSnapshot,
  recordChatWatermarkChange,
  resetChatWatermarkAuditForTests,
} from './chatWatermarkAudit';

function entry(at: number) {
  return {
    at,
    protocol: 'meshcore',
    viewKey: 'ch:0',
    previous: at - 1,
    next: at,
    reason: 'scroll' as const,
    active: true,
    appInactive: false,
    hidden: false,
    focused: true,
  };
}

describe('chatWatermarkAudit', () => {
  beforeEach(() => {
    resetChatWatermarkAuditForTests();
  });

  it('keeps only the newest bounded entries', () => {
    for (let i = 1; i <= CHAT_WATERMARK_AUDIT_MAX_ENTRIES + 5; i += 1) {
      recordChatWatermarkChange(entry(i));
    }
    const snap = getChatWatermarkAuditSnapshot();
    expect(snap).toHaveLength(CHAT_WATERMARK_AUDIT_MAX_ENTRIES);
    expect(snap[0]?.at).toBe(6);
    expect(snap.at(-1)?.at).toBe(CHAT_WATERMARK_AUDIT_MAX_ENTRIES + 5);
  });
});

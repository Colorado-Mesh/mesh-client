/**
 * Bounded in-memory audit trail for chat read-watermark changes.
 * Counts/timestamps keep only diagnostic metadata (no message text) for support bundles.
 */

export const CHAT_WATERMARK_AUDIT_MAX_ENTRIES = 64;

export type ChatWatermarkChangeReason =
  | 'message-arrival'
  | 'message-follow'
  | 'near-bottom'
  | 'scroll'
  | 'view-switch'
  | 'window-focus'
  | 'mark-unread';

export interface ChatWatermarkAuditEntry {
  at: number;
  protocol: string;
  viewKey: string;
  previous: number;
  next: number;
  reason: ChatWatermarkChangeReason;
  active: boolean;
  appInactive: boolean;
  hidden: boolean;
  focused: boolean;
}

let entries: ChatWatermarkAuditEntry[] = [];

export function recordChatWatermarkChange(entry: ChatWatermarkAuditEntry): void {
  entries.push(entry);
  if (entries.length > CHAT_WATERMARK_AUDIT_MAX_ENTRIES) {
    entries = entries.slice(entries.length - CHAT_WATERMARK_AUDIT_MAX_ENTRIES);
  }
}

export function getChatWatermarkAuditSnapshot(): ChatWatermarkAuditEntry[] {
  return entries.slice();
}

/** Test helper. */
export function resetChatWatermarkAuditForTests(): void {
  entries = [];
}

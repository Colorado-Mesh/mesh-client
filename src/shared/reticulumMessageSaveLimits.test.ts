// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import {
  RETICULUM_MESSAGE_ID_MAX_CHARS,
  RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS,
} from './reticulumMessageSaveLimits';

const SIDECAR_IPC_DOC = join(__dirname, '../../docs/reticulum-sidecar-ipc.md');

describe('Reticulum message save limits', () => {
  it('match the figures the IPC doc gives for mail the app confirms without storing', () => {
    const doc = readFileSync(SIDECAR_IPC_DOC, 'utf8');
    const payload = RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS.toLocaleString('en-US');
    const senderId = String(RETICULUM_MESSAGE_ID_MAX_CHARS);
    expect(doc).toContain(`text over ${payload} characters or a sender id over ${senderId}`);
  });
});

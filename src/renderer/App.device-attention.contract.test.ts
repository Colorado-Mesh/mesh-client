/**
 * Source contract: Device ZapOff is active-protocol-only; tray ORs all protocols;
 * ProtocolSwitcher receives attentionByProtocol; operationalLinks include MeshCom.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP_SOURCE = readFileSync(join(import.meta.dirname, 'App.tsx'), 'utf-8');

describe('App device attention ZapOff wiring (source contract)', () => {
  it('acknowledges device attention for the active protocol on Device select', () => {
    expect(APP_SOURCE).toContain("from './lib/deviceAttentionAck'");
    expect(APP_SOURCE).toContain('acknowledgeDeviceAttention');
    expect(APP_SOURCE).toContain('visibleDeviceAttentionByProtocol');
    expect(APP_SOURCE).toContain('anyDeviceAttentionVisible');
    expect(APP_SOURCE).toMatch(
      /handleNavSectionSelect[\s\S]*?id === 'device'[\s\S]*?acknowledgeDeviceAttention\(protocol\)/,
    );
  });

  it('gates rail deviceAttention to the active protocol and aggregates tray attention', () => {
    expect(APP_SOURCE).toContain('buildDeviceAttentionByProtocol');
    expect(APP_SOURCE).toContain('attentionByProtocol');
    expect(APP_SOURCE).toMatch(
      /const deviceAttention = _deviceAttentionAckGeneration >= 0 && attentionByProtocol\[protocol\]/,
    );
    expect(APP_SOURCE).toMatch(
      /const trayConnectionAttention = anyDeviceAttentionVisible\(attentionByProtocol\)/,
    );
    expect(APP_SOURCE).toMatch(/useAppTrayUnreadSync\([\s\S]*?trayConnectionAttention/);
    expect(APP_SOURCE).toContain('reticulumInterfaceAttention');
    expect(APP_SOURCE).toContain('localInterfaceNeedsAttention');
  });

  it('passes attentionByProtocol into ProtocolSwitcher', () => {
    expect(APP_SOURCE).toMatch(/attentionByProtocol=\{attentionByProtocol\}/);
  });

  it('includes MeshCom and Reticulum in operationalLinks for connection sounds', () => {
    expect(APP_SOURCE).toMatch(/key:\s*'meshcom'/);
    expect(APP_SOURCE).toMatch(/key:\s*'reticulum'/);
    expect(APP_SOURCE).toMatch(/key:\s*'meshtastic'/);
    expect(APP_SOURCE).toMatch(/key:\s*'meshcore'/);
  });
});

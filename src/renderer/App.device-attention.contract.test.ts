/**
 * Source contract: Device ZapOff is active-protocol-only; tray ORs all protocols;
 * ProtocolSwitcher receives attentionByProtocol; operationalLinks include MeshCom.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP_SOURCE = readFileSync(join(import.meta.dirname, 'App.tsx'), 'utf-8');

describe('App device attention ZapOff wiring (source contract)', () => {
  it('acknowledges device attention on committed Device navigation (shared path)', () => {
    expect(APP_SOURCE).toContain("from './lib/deviceAttentionAck'");
    expect(APP_SOURCE).toContain('acknowledgeDeviceAttention');
    expect(APP_SOURCE).toContain('visibleDeviceAttentionByProtocol');
    expect(APP_SOURCE).toContain('anyDeviceAttentionVisible');
    expect(APP_SOURCE).toMatch(
      /activeNavSection\?\.id !== 'device'[\s\S]*?acknowledgeDeviceAttention\(protocol\)/,
    );
    expect(APP_SOURCE).toContain('subscribeDeviceAttentionAck');
    const navSelectStart = APP_SOURCE.indexOf(
      'const handleNavSectionSelect = useScopeSafeCallback',
    );
    expect(navSelectStart).toBeGreaterThan(-1);
    const navSelectSlice = APP_SOURCE.slice(navSelectStart, navSelectStart + 800);
    expect(navSelectSlice).not.toContain('acknowledgeDeviceAttention');
  });

  it('gates rail deviceAttention to the active protocol and aggregates tray attention', () => {
    expect(APP_SOURCE).toContain('buildDeviceAttentionByProtocol');
    expect(APP_SOURCE).toContain('attentionByProtocol');
    expect(APP_SOURCE).toMatch(
      /const deviceAttention = deviceAttentionAckVersion >= 0 && attentionByProtocol\[protocol\]/,
    );
    expect(APP_SOURCE).toMatch(
      /const trayConnectionAttention = anyDeviceAttentionVisible\(attentionByProtocol\)/,
    );
    expect(APP_SOURCE).toMatch(/useAppTrayUnreadSync\([\s\S]*?trayConnectionAttention/);
    expect(APP_SOURCE).toContain('reticulumInterfaceAttention');
    expect(APP_SOURCE).toContain('localInterfaceNeedsAttention');
  });

  it('folds the Reticulum sidecar issue / shared-instance conflict into Reticulum attention', () => {
    expect(APP_SOURCE).toMatch(
      /reticulumInterfaceAttention:\s*latest_reticulumRuntimeRef\.current\.localInterfaceNeedsAttention === true \|\|\s*latest_reticulumRuntimeRef\.current\.sidecarIssueNeedsAttention === true/,
    );
  });

  it('counts a firmware update on Connection and badges Device while update-available', () => {
    expect(APP_SOURCE).toContain("from './lib/firmwareUpdateNotice'");
    expect(APP_SOURCE).toMatch(/Connection:\s*firmwareNoticeCount/);
    expect(APP_SOURCE).toMatch(/supported:\s*capabilities\.hasFirmwareUpdateCheck/);
    expect(APP_SOURCE).toMatch(
      /const deviceFirmwareUpdate =\s*firmwareDismissVersion >= 0 &&\s*capabilities\.hasFirmwareUpdateCheck &&\s*firmwareCheckByProtocol\[protocol\]\?\.phase === 'update-available' &&\s*readDismissedFirmwareVersion\(protocol\) !== firmwareCheckByProtocol\[protocol\]\?\.latestVersion/,
    );
    expect(APP_SOURCE).toMatch(/deviceFirmwareUpdate=\{deviceFirmwareUpdate\}/);
    expect(APP_SOURCE).not.toMatch(
      /activeSlot !== 'Connection'[\s\S]*?dismissFirmwareVersion\(protocol, result\.latestVersion\)/,
    );
  });

  it('passes attentionByProtocol and firmwareUpdateByProtocol into ProtocolSwitcher', () => {
    expect(APP_SOURCE).toMatch(/attentionByProtocol=\{attentionByProtocol\}/);
    expect(APP_SOURCE).toMatch(/firmwareUpdateByProtocol=\{firmwareUpdateByProtocol\}/);
  });

  it('includes MeshCom and Reticulum in operationalLinks for connection sounds', () => {
    expect(APP_SOURCE).toMatch(/key:\s*'meshcom'/);
    expect(APP_SOURCE).toMatch(/key:\s*'reticulum'/);
    expect(APP_SOURCE).toMatch(/key:\s*'meshtastic'/);
    expect(APP_SOURCE).toMatch(/key:\s*'meshcore'/);
  });
});

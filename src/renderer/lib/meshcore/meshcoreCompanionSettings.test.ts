import { describe, expect, it, vi } from 'vitest';

import {
  formatMeshcoreCompanionCliForLog,
  isMeshcoreCompanionSensitiveCommand,
  type MeshcoreCompanionCliResult,
} from './meshcoreCompanionCli';
import {
  applyMeshcoreCompanionSetting,
  getMeshcoreCompanionSetting,
  isWadameshFirmwareSnapshot,
  MESHCORE_COMPANION_SETTINGS,
  meshcoreCliReplyNeedsReboot,
  readAllMeshcoreCompanionSettings,
} from './meshcoreCompanionSettings';

function runnerFrom(replies: Record<string, string>) {
  return vi.fn((command: string): Promise<MeshcoreCompanionCliResult> => {
    const reply = replies[command] ?? 'Unknown command';
    return Promise.resolve(
      reply === 'Unknown command' ? { kind: 'unsupported', reply } : { kind: 'ok', reply },
    );
  });
}

const V118_WIFI_REPLIES: Record<string, string> = {
  ver: 'v1.18.0 (Build: 15 Oct 2026)',
  board: 'Heltec V3',
  'get tz.offset': '> -7',
  'get af': '> 1.0',
  'get dutycycle': '> 50.0%',
  'get int.thresh': '> 0',
  'get cad': '> off',
  'get radio.rxgain': '> on',
  'get rxdelay': '> 0.0',
  'get agc.reset.interval': '> 0',
  'get txdelay': '> 0.5',
  'get direct.txdelay': '> 0.2',
  'get wifi.enabled': '> 1',
  'get wifi.ssid': '> HomeNet',
  'get wifi.status': '> connected',
  'get wifi.ip': '> 192.168.1.40',
  'get notify': '> on',
  'get notify.sound': '> on',
  'get retry.preset': '> mobile',
  'get direct.retry': '> on',
  'get direct.retry.count': '> 4',
  'get flood.retry.count': '> 4',
  'get ble.name': '> Trail Radio',
  'get adc.multiplier': '> 1.000',
  'get buzzer': '> on',
  'get ui.show_clock': '> 1',
  'get ui.auto_off_delay': '> 60 seconds',
  'get ui.backlight_delay': '> always on (-1)',
  'get ui.backlight_on_keys': '> 1',
  'get ui.backlight_on_msgs': '> 0',
  'get ui.auto_off_blank': '> 1',
  'get ui.auto_off_keep_msgs': '> 0',
  'get ui.max_partial': '> 20',
  'get ui.nd_name': '> 1',
  'get ui.gps_action': '> once',
  gps: '> on, active, 5 sats 1s ago, continuous',
  'gps period': '> 0 (continuous)',
  'gps firstfix': '> 3600',
  'gps fence': '> 1000',
  'get advert.loc': '> prefs',
};

describe('meshcoreCompanionSettings', () => {
  it('reads and normalizes every readable setting on a WiFi build', async () => {
    const run = runnerFrom(V118_WIFI_REPLIES);
    const snap = await readAllMeshcoreCompanionSettings(run);
    expect(snap.wifiSupported).toBe(true);
    expect(snap.unsupported).toEqual([]);
    expect(snap.values).toMatchObject({
      ver: 'v1.18.0 (Build: 15 Oct 2026)',
      'tz.offset': '-7',
      af: '1.0',
      dutycycle: '50.0%',
      cad: 'off',
      'radio.rxgain': 'on',
      'wifi.enabled': 'on',
      'wifi.ssid': 'HomeNet',
      'wifi.status': 'connected',
      'wifi.ip': '192.168.1.40',
      'notify.enabled': 'on',
      'notify.sound': 'on',
      'retry.preset': 'mobile',
      'direct.retry': 'on',
      'direct.retry.count': '4',
      'flood.retry.count': '4',
      'ble.name': 'Trail Radio',
      'adc.multiplier': '1.000',
      buzzer: 'on',
      'ui.show_clock': 'on',
      'ui.backlight_delay': '-1',
      'ui.gps_action': 'once',
      'gps.period': '0',
      'gps.firstfix': '3600',
      'gps.fence': '1000',
      'advert.loc': 'prefs',
    });
    expect(run).not.toHaveBeenCalledWith('get wifi.pwd');
  });

  it('classifies normal-reply unsupported controls (adc multiplier, GPS guard) as unsupported', async () => {
    const run = runnerFrom({
      ...V118_WIFI_REPLIES,
      'get adc.multiplier': 'Error: unsupported',
      'gps fence': 'Error, gps guard not supported',
    });
    const snap = await readAllMeshcoreCompanionSettings(run);
    expect(snap.unsupported).toEqual(expect.arrayContaining(['adc.multiplier', 'gps.fence']));
    expect(snap.values['adc.multiplier']).toBeUndefined();
    expect(snap.values['gps.fence']).toBeUndefined();
    // Other GPS reads still parse normally.
    expect(snap.values['gps.period']).toBe('0');
    expect(snap.values['gps.firstfix']).toBe('3600');
  });

  it('marks GPS settings unsupported when the board has no GPS provider', async () => {
    const run = runnerFrom({
      ...V118_WIFI_REPLIES,
      gps: 'Error, gps provider not found',
      'gps period': '> 3600',
      'gps firstfix': '> 3600',
      'gps fence': '> 1000',
    });
    const snap = await readAllMeshcoreCompanionSettings(run);
    expect(snap.unsupported).toEqual(
      expect.arrayContaining(['gps.period', 'gps.firstfix', 'gps.fence']),
    );
    expect(snap.values['gps.period']).toBeUndefined();
    // advert.loc does not depend on the GPS provider and stays readable.
    expect(snap.values['advert.loc']).toBe('prefs');
    expect(run).not.toHaveBeenCalledWith('gps period');
  });

  it('marks WiFi unsupported after the probe and skips the rest of the group', async () => {
    const replies = { ...V118_WIFI_REPLIES };
    delete replies['get wifi.enabled'];
    const run = runnerFrom(replies);
    const snap = await readAllMeshcoreCompanionSettings(run);
    expect(snap.wifiSupported).toBe(false);
    expect(snap.unsupported).toEqual(
      expect.arrayContaining(['wifi.enabled', 'wifi.ssid', 'wifi.status', 'wifi.ip']),
    );
    expect(run).not.toHaveBeenCalledWith('get wifi.ssid');
  });

  it('normalizes empty SSID and disconnected IP placeholders', async () => {
    const run = runnerFrom({
      ...V118_WIFI_REPLIES,
      'get wifi.ssid': '> (not set)',
      'get wifi.ip': '> (not connected)',
      'get wifi.enabled': '> 0',
    });
    const snap = await readAllMeshcoreCompanionSettings(run);
    expect(snap.values['wifi.ssid']).toBe('');
    expect(snap.values['wifi.ip']).toBe('');
    expect(snap.values['wifi.enabled']).toBe('off');
  });

  it('builds the firmware set commands', () => {
    const cmd = (key: string, v: string) => getMeshcoreCompanionSetting(key)?.setCommand?.(v);
    expect(cmd('wifi.enabled', 'on')).toBe('set wifi.enabled 1');
    expect(cmd('wifi.enabled', 'off')).toBe('set wifi.enabled 0');
    expect(cmd('cad', 'on')).toBe('set cad on');
    expect(cmd('tz.offset', ' -7 ')).toBe('set tz.offset -7');
    expect(cmd('wifi.pwd', 'p w ')).toBe('set wifi.pwd p w ');
    expect(cmd('pin', '123456')).toBe('set pin 123456');
    expect(cmd('ble.name', ' Trail ')).toBe('set ble.name Trail');
    expect(cmd('ble.name', '')).toBe('set ble.name');
    expect(cmd('adc.multiplier', '1.05')).toBe('set adc.multiplier 1.05');
    expect(cmd('buzzer', 'off')).toBe('set buzzer off');
    expect(cmd('ui.show_clock', 'on')).toBe('set ui.show_clock 1');
    expect(cmd('ui.backlight_delay', '-2')).toBe('set ui.backlight_delay -2');
    expect(cmd('ui.gps_action', 'once')).toBe('set ui.gps_action once');
    expect(cmd('gps.period', '3600')).toBe('gps period 3600');
    expect(cmd('gps.firstfix', '0')).toBe('gps firstfix 0');
    expect(cmd('gps.fence', '250')).toBe('gps fence 250');
    expect(cmd('advert.loc', 'share')).toBe('set advert.loc share');
  });

  it('validates ranges and formats', () => {
    const v = (key: string, value: string) =>
      getMeshcoreCompanionSetting(key)?.validate?.(value) ?? null;
    expect(v('tz.offset', '15')).toBe('outOfRange');
    expect(v('tz.offset', '1.5')).toBeNull();
    expect(v('tz.offset', '5.25')).toBeNull();
    expect(v('af', 'abc')).toBe('notNumber');
    expect(v('af', '2.5')).toBeNull();
    expect(v('txdelay', '2.1')).toBe('outOfRange');
    expect(v('pin', '12345')).toBe('pinFormat');
    expect(v('pin', '0')).toBeNull();
    expect(v('wifi.ssid', '')).toBe('required');
    expect(v('wifi.ssid', 'x'.repeat(33))).toBe('tooLong');
    expect(v('wifi.ssid', 'a|b')).toBeNull();
    expect(v('wifi.pwd', '')).toBeNull();
    expect(v('wifi.pwd', 'bad\npwd')).toBe('invalidChars');
    expect(v('retry.preset', 'car')).toBe('invalidPreset');
    expect(v('retry.preset', 'rooftop')).toBeNull();
    expect(v('direct.retry.count', '0')).toBe('outOfRange');
    expect(v('flood.retry.count', '0')).toBeNull();
    expect(v('adc.multiplier', '10.1')).toBe('outOfRange');
    expect(v('ble.name', '')).toBeNull();
    expect(v('ble.name', 'x'.repeat(32))).toBe('tooLong');
    expect(v('ui.backlight_delay', '-2')).toBeNull();
    expect(v('ui.backlight_delay', '-3')).toBe('outOfRange');
    expect(v('ui.gps_action', 'sometimes')).toBe('invalidChoice');
    expect(v('gps.firstfix', '86401')).toBe('outOfRange');
    expect(v('advert.loc', 'always')).toBe('invalidChoice');
    expect(v('advert.loc', 'share')).toBeNull();
  });

  it('applies a setting and reports reboot requirements', async () => {
    const run = runnerFrom({ 'set wifi.enabled 1': '> wifi.enabled is now 1 (reboot to apply)' });
    await expect(applyMeshcoreCompanionSetting(run, 'wifi.enabled', 'on')).resolves.toEqual({
      ok: true,
      reply: 'wifi.enabled is now 1 (reboot to apply)',
      rebootRequired: true,
    });
  });

  it('reports firmware error replies as not ok', async () => {
    const run = runnerFrom({ 'set radio.rxgain on': 'Error: unsupported' });
    await expect(applyMeshcoreCompanionSetting(run, 'radio.rxgain', 'on')).resolves.toMatchObject({
      ok: false,
      rebootRequired: false,
    });
  });

  it('refuses invalid values and read-only keys before sending', async () => {
    const run = runnerFrom({});
    await expect(applyMeshcoreCompanionSetting(run, 'tz.offset', '99')).rejects.toThrow();
    await expect(applyMeshcoreCompanionSetting(run, 'ver', 'x')).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it('flags password and PIN commands as sensitive', () => {
    expect(isMeshcoreCompanionSensitiveCommand('set wifi.pwd hunter2')).toBe(true);
    expect(isMeshcoreCompanionSensitiveCommand('ab|get wifi.pwd')).toBe(true);
    expect(isMeshcoreCompanionSensitiveCommand('set pin 123456')).toBe(true);
    expect(isMeshcoreCompanionSensitiveCommand('get wifi.ssid')).toBe(false);
  });

  it('redacts secrets from log lines', () => {
    const line = formatMeshcoreCompanionCliForLog('set wifi.pwd hunter2', '> wifi.pwd updated');
    expect(line).not.toContain('hunter2');
    expect(line).toContain('[redacted]');
    expect(formatMeshcoreCompanionCliForLog('get wifi.pwd', '> hunter2')).not.toContain('hunter2');
    expect(formatMeshcoreCompanionCliForLog('set pin 123456')).not.toContain('123456');
    expect(formatMeshcoreCompanionCliForLog('get wifi.ssid', '> Home')).toContain('Home');
  });

  it('detects reboot-to-apply replies', () => {
    expect(meshcoreCliReplyNeedsReboot('OK - reboot to apply')).toBe(true);
    expect(
      meshcoreCliReplyNeedsReboot('> wifi.ssid is now x (set wifi.pwd too, then reboot)'),
    ).toBe(true);
    expect(meshcoreCliReplyNeedsReboot('OK')).toBe(false);
  });

  it('has unique keys', () => {
    const keys = MESHCORE_COMPANION_SETTINGS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('detects WADAMESH and meshcomod firmware from the version reply', () => {
    expect(
      isWadameshFirmwareSnapshot({ values: { ver: 'wadamesh beta_112 (Build: 07-Dec-2026)' } }),
    ).toBe(true);
    expect(isWadameshFirmwareSnapshot({ values: { ver: 'meshcomod 1.18' } })).toBe(true);
    expect(isWadameshFirmwareSnapshot({ values: { ver: 'v1.19.0 (Build: 15 Oct 2026)' } })).toBe(
      false,
    );
  });
});

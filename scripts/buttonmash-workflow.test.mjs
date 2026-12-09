// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/buttonmash.yaml', 'utf8');
const config = JSON.parse(readFileSync('buttonmash.config.json', 'utf8'));

// Buttonmash compiles every ignore pattern case-insensitively.
const isIgnored = (message) =>
  config.detectors.ignorePatterns.some((pattern) => {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    return new RegExp(pattern, 'i').test(message); // eslint-disable-line security/detect-non-literal-regexp -- checked-in CI config
  });

// "Reset <sound event>" in App > Notification sounds: the event names the settings screen shows.
const soundSettings = readFileSync('src/renderer/components/NotificationSoundSettings.tsx', 'utf8');
const soundLabelKeys = [
  .../'notificationSounds\.(\w+)'/g[Symbol.matchAll](
    /const EVENT_LABELS = \{([\s\S]*?)\} as const;/.exec(soundSettings)?.[1] ?? '',
  ),
].map((match) => match[1]);
const soundStrings = JSON.parse(
  readFileSync('src/renderer/locales/en/translation.json', 'utf8'),
).notificationSounds;
const isSafeName = (name) =>
  config.guardrails.destructive.safeNames.some((pattern) => {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    return new RegExp(pattern, 'i').test(name); // eslint-disable-line security/detect-non-literal-regexp -- checked-in CI config
  });

describe('Buttonmash CI', () => {
  it('runs the Vite renderer through the browser-safe Electron API stub', () => {
    expect(workflow).toContain('pnpm exec vite --host 127.0.0.1 --port 4173 --strictPort');
    expect(workflow).toContain('target: http://127.0.0.1:4173');
    expect(workflow).toContain('uses: ./.github/actions/setup-node-pnpm');
  });

  it('pins actions and the CLI while keeping the run bounded and safe', () => {
    expect(workflow).toContain('uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803');
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).toContain('uses: ./.github/actions/setup-node-pnpm');
    expect(workflow).toContain("node-version: '22.23.2'");
    expect(workflow).toContain('uses: cj-vana/buttonmash@4928771df5625a6cb72207aa5201687e24849184');
    expect(workflow).toContain(
      'uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a',
    );
    expect(workflow).toContain("version: '0.5.0'");
    expect(config.seed).toBe('ci');
    expect(config.budget).toMatchObject({
      maxActions: 350,
      maxDurationMs: 300_000,
      maxDepth: 8,
      maxPages: 2,
      saturationLimit: 50,
      actionTimeoutMs: 10_000,
      interactionTimeoutMs: 1_500,
      readyTimeoutMs: 5_000,
    });
    expect(config.explore).toMatchObject({
      crawl: false,
      weights: { dblclick: 0, back: 0, forward: 0 },
      forms: { enabled: false },
    });
    expect(config.guardrails.billing.mode).toBe('refuse');
    // Buttonmash blocks font and media requests by default. Letting them through keeps the run
    // drawing text in the bundled IBM Plex fonts the app serves from its own origin.
    expect(config.guardrails.blockMedia).toBe(false);
    expect(config.detectors.ignorePatterns).toContain(
      'controls\\.start\\(\\) should only be called after a component has mounted',
    );
    expect(config.detectors.ignorePatterns).toContain(
      "Cannot read properties of undefined \\(reading '_leaflet_pos'\\)",
    );
    // Headless CI Chromium may still surface legacy Web Bluetooth noise from stubs.
    expect(config.detectors.ignorePatterns).toContain(
      '\\[WebBluetooth\\] navigator\\.bluetooth is UNDEFINED!',
    );
    expect(config.detectors.ignorePatterns).toContain('Web Bluetooth is not available');
    // Headless runners often have no audio device; chat/connection tones open AudioContext.
    expect(config.detectors.ignorePatterns).toContain(
      'The AudioContext encountered an error from the audio device or the WebAudio renderer',
    );
    expect(config.failOn).toBe('high');
  });

  it.each([
    '[useMeshtasticRuntime] Connection failed: BLE peripheral ID required',
    '[useMeshcoreRuntime] connect error BLE peripheral ID required',
  ])('keeps missing-device wiring failures visible: %s', (message) => {
    expect(isIgnored(message)).toBe(false);
  });

  it('ignores headless AudioContext device errors', () => {
    expect(
      isIgnored(
        'The AudioContext encountered an error from the audio device or the WebAudio renderer.',
      ),
    ).toBe(true);
  });

  it('lets the monkey reset a notification sound, and nothing else named Reset', () => {
    // Each Reset only restores that sound's default tone and volume.
    expect(soundLabelKeys.length).toBeGreaterThanOrEqual(9);
    for (const key of soundLabelKeys) {
      const name = soundStrings.resetFor.replace('{{event}}', soundStrings[key]);
      expect(isSafeName(name), name).toBe(true);
    }
    for (const name of [
      'Reset',
      'Reset node database',
      'Factory reset',
      'Reset Channel messages now',
    ]) {
      expect(isSafeName(name), name).toBe(false);
    }
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  formatHelpTopicsGeneratedTs,
  githubHeadingSlug,
  isValidHelpTopicToken,
  mergeHelpTopicHits,
  parseHelpTopicMarkers,
  runGenerateHelpTopics,
} from './generate-help-topics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('generate-help-topics', () => {
  it('slugs headings like docLinks.githubHeadingSlug', () => {
    expect(githubHeadingSlug('MQTT "Connection refused" or broker unreachable')).toBe(
      'mqtt-connection-refused-or-broker-unreachable',
    );
  });

  it('validates topic tokens', () => {
    expect(isValidHelpTopicToken('serial_permission')).toBe(true);
    expect(isValidHelpTopicToken('log:ble-connection')).toBe(true);
    expect(isValidHelpTopicToken('log:Bad')).toBe(false);
    expect(isValidHelpTopicToken('Ble-Adapter')).toBe(false);
  });

  it('ignores help-topics markers inside fenced blocks with nested shorter fences', () => {
    const md = `## Outer

\`\`\`\`text
nested
\`\`\`
<!-- help-topics: ignored_in_fence -->
\`\`\`\`

### Real

<!-- help-topics: serial_no_device -->

Body
`;
    const hits = parseHelpTopicMarkers(md, 'troubleshooting', 'docs/troubleshooting.md');
    expect(hits.map((h) => h.id)).toEqual(['serial_no_device']);
  });

  it('parses markers under headings and ignores fenced blocks', () => {
    const md = `# Title

## Bluetooth

### BLE known issues

<!-- help-topics: ble_adapter_missing, log:ble-connection -->

Body

\`\`\`
<!-- help-topics: ignored_token -->
\`\`\`
`;
    const hits = parseHelpTopicMarkers(md, 'troubleshooting', 'docs/troubleshooting.md');
    expect(hits.map((h) => h.id)).toEqual(['ble_adapter_missing', 'log:ble-connection']);
    expect(hits[0].docsAnchor).toBe('ble-known-issues');
  });

  it('rejects duplicate topic ids', () => {
    expect(() =>
      mergeHelpTopicHits([
        { id: 'a', docsPage: 'troubleshooting', docsAnchor: 'one', sourcePath: 'a.md' },
        { id: 'a', docsPage: 'troubleshooting', docsAnchor: 'two', sourcePath: 'b.md' },
      ]),
    ).toThrow(/Duplicate help-topic id "a"/);
  });

  it('formats generated output from fixture markdown', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'help-topics-'));
    try {
      const docsDir = path.join(tmp, 'docs');
      fs.mkdirSync(docsDir);
      fs.writeFileSync(
        path.join(docsDir, 'troubleshooting.md'),
        `### Serial port not detected\n\n<!-- help-topics: serial_no_device -->\n\nBody\n`,
        'utf8',
      );
      const markdown = fs.readFileSync(path.join(docsDir, 'troubleshooting.md'), 'utf8');
      const hits = parseHelpTopicMarkers(markdown, 'troubleshooting', 'docs/troubleshooting.md');
      const byId = mergeHelpTopicHits(hits);
      const next = formatHelpTopicsGeneratedTs(byId);
      const outPath = path.join(tmp, 'helpTopics.generated.ts');
      fs.writeFileSync(outPath, next, 'utf8');
      expect(fs.readFileSync(outPath, 'utf8')).toMatch(/serial_no_device/);
      expect(byId.serial_no_device.docsAnchor).toBe('serial-port-not-detected');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('--check passes for the repo generated file', () => {
    const result = runGenerateHelpTopics({ check: true, root: ROOT });
    expect(result.code).toBe(0);
    expect(result.topicCount).toBeGreaterThan(0);
  });

  it('writes when the generated file is missing without existsSync TOCTOU', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'help-topics-write-'));
    try {
      const docsDir = path.join(tmp, 'docs');
      fs.mkdirSync(docsDir);
      fs.writeFileSync(
        path.join(docsDir, 'troubleshooting.md'),
        `### Serial port not detected\n\n<!-- help-topics: serial_no_device -->\n\nBody\n`,
        'utf8',
      );
      for (const name of [
        'troubleshooting-meshcore.md',
        'troubleshooting-reticulum.md',
        'troubleshooting-meshcom.md',
        'log-analysis.md',
      ]) {
        fs.writeFileSync(path.join(docsDir, name), `# Empty\n`, 'utf8');
      }
      const outPath = path.join(tmp, 'src', 'shared', 'helpTopics.generated.ts');
      const result = runGenerateHelpTopics({ root: tmp, outPath });
      expect(result.code).toBe(0);
      expect(result.written).toBe(true);
      expect(fs.readFileSync(outPath, 'utf8')).toMatch(/serial_no_device/);

      const again = runGenerateHelpTopics({ root: tmp, outPath });
      expect(again.code).toBe(0);
      expect(again.written).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

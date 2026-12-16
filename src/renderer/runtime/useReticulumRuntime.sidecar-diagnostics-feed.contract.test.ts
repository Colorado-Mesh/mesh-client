import { describe, expect, it } from 'vitest';

import {
  extractUseCallbackBody,
  loadRuntimeSource,
} from '@/renderer/lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useReticulumRuntime.ts');

describe('useReticulumRuntime sidecar diagnostics feed', () => {
  const body = extractUseCallbackBody(SOURCE, 'syncDiagnosticsFromSidecar');

  it('observes sidecar status independently of the proxied diagnostics read', () => {
    // proxyGet rejects while the helper is down, which is when lastError is set; observing only
    // after Promise.all resolves would never mirror that error into the connection trace.
    expect(body).toMatch(
      /const statusPromise = window\.electronAPI\.reticulum\.getStatus\(\)\.then\(\(status\) => \{\s*reticulumSidecarDiagnosticsFeed\.observe\(status\);/,
    );
    const statusIdx = body.indexOf('const statusPromise');
    const allIdx = body.indexOf('await Promise.all(');
    expect(statusIdx).toBeGreaterThan(-1);
    expect(statusIdx).toBeLessThan(allIdx);
    expect(body.match(/reticulumSidecarDiagnosticsFeed\.observe\(/g)).toHaveLength(1);
  });

  it('also observes status updates pushed from the main process', () => {
    const statusIdx = SOURCE.indexOf('window.electronAPI.reticulum.onStatus((status) => {');
    expect(statusIdx).toBeGreaterThan(-1);
    const slice = SOURCE.slice(statusIdx, statusIdx + 300);
    expect(slice).toMatch(/reticulumSidecarDiagnosticsFeed\.observe\(status\);/);
  });
});

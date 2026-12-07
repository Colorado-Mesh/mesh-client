import { describe, expect, it } from 'vitest';

import {
  extractUseCallbackBody,
  loadRuntimeSource,
} from '@/renderer/lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useReticulumRuntime.ts');

describe('useReticulumRuntime sidecar issue attention (Device ZapOff)', () => {
  const body = extractUseCallbackBody(SOURCE, 'syncDiagnosticsFromSidecar');

  it('derives attention from the sidecar alert, enabled interfaces and the instance conflict', () => {
    expect(body).toMatch(/reticulumSidecarProblemNeedsAttention\(\{/);
    expect(body).toMatch(/alert:\s*sidecarStatus\.interfaceIssueAlert/);
    expect(body).toMatch(/sharedInstanceConflict:\s*instanceStatus\.sharedInstanceConflict/);
  });

  it('clears when the sidecar is not running', () => {
    expect(body).toMatch(
      /if \(!sidecarStatus\.running\) \{\s*setSidecarIssueNeedsAttention\(false\)/,
    );
  });

  it('keeps the last value when the instance status read fails', () => {
    // A missed read must not hide an active conflict: the setter is skipped on null.
    expect(body).toMatch(
      /instanceStatus != null &&[\s\S]*?\) \{\s*setSidecarIssueNeedsAttention\(/,
    );
  });

  it('drops an instance-status reply that lands after stop or disconnect', () => {
    const captureIdx = body.indexOf(
      'const lifecycleGeneration = sidecarLifecycleGenerationRef.current',
    );
    const fetchIdx = body.indexOf('await fetchReticulumInstanceStatus()');
    expect(captureIdx).toBeGreaterThan(-1);
    expect(captureIdx).toBeLessThan(fetchIdx);
    expect(body).toMatch(
      /lifecycleGeneration === sidecarLifecycleGenerationRef\.current[\s\S]*?setSidecarIssueNeedsAttention\(/,
    );
    // Both teardown paths bump the generation before clearing attention.
    expect(
      SOURCE.match(
        /sidecarLifecycleGenerationRef\.current \+= 1;\s*setSidecarIssueNeedsAttention\(false\)/g,
      ),
    ).toHaveLength(2);
  });

  it('resets on both sidecar-stop teardown and manual disconnect', () => {
    expect(SOURCE.match(/setSidecarIssueNeedsAttention\(false\)/g)?.length).toBeGreaterThanOrEqual(
      3,
    );
    expect(SOURCE).toMatch(
      /localInterfaceNeedsAttention,\s*sidecarIssueNeedsAttention,\s*messages/,
    );
  });
});

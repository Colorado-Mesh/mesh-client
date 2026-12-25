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
    expect(body).toMatch(/observedAtMs,/);
    expect(body).toMatch(/sharedInstanceConflict:\s*instanceStatus\.sharedInstanceConflict/);
  });

  it('clears when the sidecar is not running', () => {
    expect(body).toMatch(
      /if \(!sidecarStatus\.running\) \{\s*if \(isCurrentAttentionSync\(\)\) setSidecarIssueNeedsAttention\(false\)/,
    );
  });

  it('keeps the last value when the instance status read fails', () => {
    // A missed read must not hide an active conflict: the setter is skipped on null.
    expect(body).toMatch(
      /instanceStatus != null && isCurrentAttentionSync\(\)\) \{\s*setSidecarIssueNeedsAttention\(/,
    );
  });

  it('captures the generation and a sync sequence before the diagnostics bundle starts', () => {
    const generationIdx = body.indexOf(
      'const lifecycleGeneration = sidecarLifecycleGenerationRef.current',
    );
    const sequenceIdx = body.indexOf('++sidecarDiagnosticsSyncSeqRef.current');
    const bundleIdx = body.indexOf('Promise.all([');
    const fetchIdx = body.indexOf('await fetchReticulumInstanceStatus()');
    expect(generationIdx).toBeGreaterThan(-1);
    expect(sequenceIdx).toBeGreaterThan(-1);
    expect(generationIdx).toBeLessThan(bundleIdx);
    expect(sequenceIdx).toBeLessThan(bundleIdx);
    expect(bundleIdx).toBeLessThan(fetchIdx);
  });

  it('only the latest sync in the current lifecycle may write attention', () => {
    expect(body).toMatch(
      /isCurrentAttentionSync = \(\) =>\s*lifecycleGeneration === sidecarLifecycleGenerationRef\.current &&\s*syncSequence === sidecarDiagnosticsSyncSeqRef\.current/,
    );
    // Every attention write in the callback is behind the guard.
    expect(body.match(/setSidecarIssueNeedsAttention\(/g)).toHaveLength(2);
    expect(body.match(/isCurrentAttentionSync\(\)/g)).toHaveLength(2);
  });

  it('bumps the generation in both teardown paths before clearing attention', () => {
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

  it('re-syncs attention when a pushed alert clears (not only while an alert is active)', () => {
    const statusEffect = SOURCE.slice(
      SOURCE.indexOf('window.electronAPI.reticulum.onStatus('),
      SOURCE.indexOf('window.electronAPI.reticulum.onStatus(') + 9000,
    );
    expect(statusEffect).toMatch(
      /const alertChanged = alertSig !== lastSidecarIssueAlertSigRef\.current/,
    );
    expect(statusEffect).toMatch(/status\.healthy === false \|\|\s*alertChanged/);
  });

  it('reconciles at the stale-window boundary and on off-protocol window wake', () => {
    expect(SOURCE).toMatch(
      /alertLastAtMs \+ RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS \+ 1 - Date\.now\(\)/,
    );
    expect(SOURCE).toMatch(
      /if \(\s*!localInterfaceNeedsAttentionRef\.current &&\s*!sidecarIssueNeedsAttentionRef\.current\s*\) \{\s*return;\s*\}/,
    );
  });

  it('does not hand superseded wake-refresh rows to diagnostics sync', () => {
    expect(SOURCE).toMatch(
      /const health = \{\s*interfaces,\s*osSerialPorts,\s*observedAtMs: interfaceObservation\.observedAtMs,\s*refreshGeneration: generation,\s*\};/,
    );
    expect(
      SOURCE.match(
        /if \(health\.refreshGeneration !== queueRefreshGenerationRef\.current\) return;/g,
      ),
    ).toHaveLength(2);
    expect(SOURCE).toMatch(
      /const lifecycleGeneration = sidecarLifecycleGenerationRef\.current;\s*const health = await refreshLocalInterfacesFromSidecar\(\);\s*if \(\s*health\.refreshGeneration !== queueRefreshGenerationRef\.current \|\|\s*lifecycleGeneration !== sidecarLifecycleGenerationRef\.current\s*\) \{\s*return;\s*\}\s*await syncDiagnosticsFromSidecar\(health\);/,
    );
  });

  it('keeps a pending background-resume timer when attention changes before it fires', () => {
    expect(SOURCE).toMatch(
      /localInterfaceNeedsAttentionRef\.current = localInterfaceNeedsAttention;[\s\S]{0,160}sidecarIssueNeedsAttentionRef\.current = sidecarIssueNeedsAttention;/,
    );
    const resumeStart = SOURCE.indexOf(
      'One coalesced full refresh when the window becomes visible',
    );
    expect(resumeStart).toBeGreaterThan(-1);
    const resumeEnd = SOURCE.indexOf('const connectAutomatic = useCallback(', resumeStart);
    expect(resumeEnd).toBeGreaterThan(resumeStart);
    const resumeEffect = SOURCE.slice(resumeStart, resumeEnd);
    const depsStart = resumeEffect.lastIndexOf('}, [');
    expect(depsStart).toBeGreaterThan(-1);
    const deps = resumeEffect.slice(depsStart);
    expect(deps).toContain('refreshLocalInterfacesFromSidecar');
    expect(deps).not.toContain('localInterfaceNeedsAttention');
    expect(deps).not.toContain('sidecarIssueNeedsAttention');
  });
});

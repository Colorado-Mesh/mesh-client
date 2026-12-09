/**
 * Source contract: useReticulumRuntime wires catchUpRecentInboundLxmf on connect,
 * restart, WS lag/reconnect, and periodic tick — without a full runtime integration mock.
 */
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useReticulumRuntime.ts');

describe('useReticulumRuntime inbound LXMF catch-up wiring (source contract)', () => {
  it('imports catchUpRecentInboundLxmf and wraps it in a useCallback', () => {
    expect(SOURCE).toMatch(
      /import \{ catchUpRecentInboundLxmf as runInboundLxmfCatchUp \} from '@\/renderer\/lib\/reticulum\/catchUpRecentInboundLxmf'/,
    );
    expect(SOURCE).toMatch(
      /const catchUpRecentInboundLxmf = useCallback\(\s*async \(opts\?: \{ sinceTs\?: number; sinceSeq\?: number; reason\?: string \}\) => \{/,
    );
    expect(SOURCE).toContain('await runInboundLxmfCatchUp({');
  });

  it('catches up after connect and restartStack', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toContain("await catchUpRecentInboundLxmf({ reason: 'connect' })");

    const restartBody = extractUseCallbackBody(SOURCE, 'restartStackOnce');
    expect(restartBody).toContain("await catchUpRecentInboundLxmf({ reason: 'restartStack' })");
  });

  it('does not apply contact or message hydrate after the resume generation changes', () => {
    const contacts = extractUseCallbackBody(SOURCE, 'refreshContactsFromSidecar');
    const contactGen = contacts.indexOf('const generation = resumeGenerationRef.current');
    const contactFetch = contacts.indexOf('await measureRendererTimingAsync');
    const contactGuard = contacts.indexOf(
      'if (resumeGenerationRef.current !== generation) return;',
    );
    const contactApply = contacts.indexOf('applyContactNodesFromStore()');
    expect(contactGen).toBeGreaterThan(-1);
    expect(contactGen).toBeLessThan(contactFetch);
    expect(contactFetch).toBeLessThan(contactGuard);
    expect(contactGuard).toBeLessThan(contactApply);

    const messages = extractUseCallbackBody(SOURCE, 'loadMessagesFromDb');
    const messageGen = messages.indexOf('const generation = resumeGenerationRef.current');
    const messageRead = messages.indexOf('await window.electronAPI.db.getReticulumMessages');
    const messageGuard = messages.indexOf(
      'if (resumeGenerationRef.current !== generation) return;',
    );
    const messageMerge = messages.indexOf('mergeMessageRecordsFromDbForIdentity');
    expect(messageGen).toBeGreaterThan(-1);
    expect(messageGen).toBeLessThan(messageRead);
    expect(messageRead).toBeLessThan(messageGuard);
    expect(messageGuard).toBeLessThan(messageMerge);
  });

  it('hydrateRawPackets drops the list update when the resume generation changed mid-fetch', () => {
    const body = extractUseCallbackBody(SOURCE, 'hydrateRawPackets');
    const captureAt = body.indexOf('const generation = resumeGenerationRef.current');
    const fetchAt = body.indexOf('await useReticulumPacketStore.getState().hydrateFromSidecar()');
    const guardAt = body.indexOf('if (resumeGenerationRef.current !== generation) return;');
    const setAt = body.indexOf('setRawPackets(');
    expect(captureAt).toBeGreaterThan(-1);
    expect(captureAt).toBeLessThan(fetchAt);
    expect(fetchAt).toBeLessThan(guardAt);
    expect(guardAt).toBeLessThan(setAt);
  });

  it('restartStack soft-restarts via proxyPost without stop/start SIGTERM', () => {
    const restartBody = extractUseCallbackBody(SOURCE, 'restartStackOnce');
    expect(restartBody).toContain("proxyPost('/api/v1/stack/restart'");
    expect(restartBody).not.toContain('reticulum.stop()');
    expect(restartBody).not.toContain('reticulum.start(');
  });

  it('explicit disconnect still SIGTERMs the sidecar process', () => {
    const disconnectBody = extractUseCallbackBody(SOURCE, 'disconnect');
    expect(disconnectBody).toContain('reticulum.stop()');
  });

  it('catches up on WS events_lagged and ws_reconnect', () => {
    expect(SOURCE).toMatch(
      /evt\.type === 'events_lagged'[\s\S]*?catchUpRecentInboundLxmf\(\{ reason: 'events_lagged' \}\)/,
    );
    expect(SOURCE).toMatch(
      /evt\.type === 'ws_connected'[\s\S]*?reconnect === true[\s\S]*?catchUpRecentInboundLxmf\(\{ reason: 'ws_reconnect' \}\)/,
    );
  });

  it('catches up once after remote propagation sync Completes', () => {
    expect(SOURCE).toMatch(
      /wasSyncActive[\s\S]*?p\.active === false[\s\S]*?normalizedProgress >= 100[\s\S]*?catchUpRecentInboundLxmf\(\{ reason: 'propagation_sync' \}\)/,
    );
    expect(SOURCE).toContain('propagation-retrieve catch-up after sync Completes');
  });

  it('schedules periodic catch-up while the stack is active', () => {
    expect(SOURCE).toMatch(/void catchUpRecentInboundLxmf\(\{/);
    expect(SOURCE).toContain("reason: 'periodic'");
    expect(SOURCE).toContain('inboundCatchUpWatermarkSeq');
    expect(SOURCE).toMatch(/RETICULUM_INBOUND_LXMF_CATCHUP_MS/);
  });

  it('advances the catch-up watermark on live inbound ingest', () => {
    const ingestBody = extractUseCallbackBody(SOURCE, 'ingestLxmfPayload');
    expect(ingestBody).toContain('advanceReticulumInboundCatchUpWatermark(');
    expect(ingestBody).toContain('p.timestamp');
    expect(ingestBody).toContain('p.ring_seq');
    expect(ingestBody).toMatch(/p\.direction !== 'outbound'/);
  });
});

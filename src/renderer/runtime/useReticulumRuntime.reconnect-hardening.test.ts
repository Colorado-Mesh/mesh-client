// @vitest-environment jsdom
/**
 * Source contract tests for useReticulumRuntime sidecar reconnect hardening.
 */
import { describe, expect, it } from 'vitest';

import {
  assertPowerResumeSkipsOnExplicitDisconnect,
  extractUseCallbackBody,
  loadRuntimeSource,
} from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useReticulumRuntime.ts');

describe('useReticulumRuntime reconnect hardening (regression)', () => {
  it('ignores sidecar stop status while connect is in flight', () => {
    expect(SOURCE).toMatch(
      /if \(status\.running\) return;[\s\S]*?if \(connectInFlightRef\.current\) return;/,
    );
  });

  it('awaits in-flight stack ops instead of silent no-op on connect', () => {
    expect(SOURCE).toMatch(
      /if \(connectInFlightRef\.current\) \{[\s\S]*?connectInFlightDoneRef\.current[\s\S]*?await pending/,
    );
    expect(SOURCE).not.toMatch(
      /const connect = useCallback\(async \(\) => \{[\s\S]*?if \(connectInFlightRef\.current\) return;/,
    );
  });

  it('re-runs connect after coalescing when reuseIfRunning is false', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toContain('opts?.reuseIfRunning !== false');
    const awaitPendingIdx = connectBody.indexOf('await pending.catch');
    const coalescedReturnIdx = connectBody.indexOf(
      'if (opts?.reuseIfRunning !== false)',
      awaitPendingIdx,
    );
    expect(awaitPendingIdx).toBeGreaterThan(-1);
    expect(coalescedReturnIdx).toBeGreaterThan(awaitPendingIdx);
    // Fresh-start falls through into a new flight rather than returning early.
    expect(connectBody.slice(coalescedReturnIdx, coalescedReturnIdx + 120)).toContain('return;');
  });

  it('restartStack awaits in-flight connect before restarting', () => {
    expect(SOURCE).toMatch(
      /const restartStackOnce = useCallback\(\s*async \([^)]*\) => \{[\s\S]*?if \(connectInFlightRef\.current\) \{[\s\S]*?await pending/,
    );
    expect(SOURCE).not.toMatch(
      /const restartStackOnce = useCallback\(\s*async \([^)]*\) => \{[\s\S]*?if \(connectInFlightRef\.current\) \{\s*return;/,
    );
  });

  it('does not treat connecting as an active session for sidecar stop reconnect', () => {
    expect(SOURCE).toMatch(
      /const wasActive =[\s\S]*?stateRef\.current\.status === 'configured'[\s\S]*?stateRef\.current\.status === 'connected'[\s\S]*?stateRef\.current\.status === 'stale'/,
    );
    expect(SOURCE).not.toMatch(/const wasActive = stateRef\.current\.status !== 'disconnected'/);
  });

  it('starts the BLE connect grace window when the sidecar starts or restarts', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    const restartBody = extractUseCallbackBody(SOURCE, 'restartStackOnce');
    expect(connectBody).toContain('beginReticulumBleConnectGrace();');
    expect(restartBody).toContain('beginReticulumBleConnectGrace();');
  });

  it('is concurrent-safe: stack connecting does not disconnect LoRa GATT sessions', () => {
    // Reticulum stack start/connect must not tear down Meshtastic/MeshCore GATT.
    // releaseGattBleCentral is reserved for bleBondRemoved recovery (dual-central pause).
    expect(SOURCE).not.toContain('useReticulumNobleBleYieldWatcher');
    expect(SOURCE).not.toMatch(/disconnectAll\s*\(/);
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).not.toMatch(
      /gattSidecarProxy|disconnectAll|disconnectGatt|releaseGattBleCentral/,
    );
    // Bond-recovery path may pause LoRa GATT; keep it out of connect().
    expect(SOURCE).toMatch(/bleBondRemoved[\s\S]*?releaseGattBleCentral\(\)/);
    // Healthy online BLE RNode must not permanently exclusive-hold LoRa GATT
    // (that blocked MeshCore BLE coexistence after #1034).
    expect(SOURCE).not.toContain('rnodeBleOnlineLoRaHoldRef');
    expect(SOURCE).not.toMatch(/isReticulumBleRnodeOnline[\s\S]*?releaseGattBleCentral/);
  });
});

describe('useReticulumRuntime manual disconnect must not auto-reconnect', () => {
  it('finalizeDriverDisconnect delegates to full disconnect', () => {
    expect(SOURCE).toMatch(
      /finalizeDriverDisconnect: async \(\) => \{[\s\S]*?await disconnect\(\)/,
    );
  });

  it('disconnect sets suppressReconnect before stopping sidecar', () => {
    const disconnectRe =
      /const disconnect = useCallback\(async \(\) => \{[\s\S]*?\}, \[[^\]]*syncConnectionStore[^\]]*\]\);/;
    const disconnectBody = disconnectRe.exec(SOURCE)?.[0];
    expect(disconnectBody).toBeDefined();
    expect(disconnectBody).toContain('suppressReconnectRef.current = true');
    expect(disconnectBody).toContain('setReticulumManualStackStopSuppress(true)');
    const suppressIndex = disconnectBody!.indexOf('suppressReconnectRef.current = true');
    const stopIndex = disconnectBody!.indexOf('reticulum.stop()');
    expect(suppressIndex).toBeGreaterThanOrEqual(0);
    expect(stopIndex).toBeGreaterThan(suppressIndex);
  });

  it('sidecar stop autostart reconnect respects suppressReconnect', () => {
    expect(SOURCE).toMatch(
      /if \(!suppressReconnectRef\.current && isReticulumAutostartEnabled\(\)\) \{/,
    );
  });

  it('keeps suppressReconnect sticky across sidecar stop (cleared only by connect)', () => {
    // Manual Stop/Disconnect must stay suppressed through stop status and power resume
    // until an intentional connect() clears the flag.
    const onStatusRe =
      /window\.electronAPI\.reticulum\.onStatus\(\(status\) => \{[\s\S]*?\n {4}\}\);/;
    const onStatusBody = onStatusRe.exec(SOURCE)?.[0];
    expect(onStatusBody).toBeDefined();
    expect(onStatusBody).toMatch(
      /if \(wasActive\) \{[\s\S]*?if \(!suppressReconnectRef\.current && isReticulumAutostartEnabled\(\)\) \{/,
    );
    expect(onStatusBody).not.toMatch(/suppressReconnectRef\.current = false/);

    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toMatch(/isReticulumManualStackStopSuppress\(\)/);
    expect(connectBody).toMatch(
      /suppressReconnectRef\.current = false;\s*connectInFlightRef\.current = true;/,
    );
  });

  it('onPowerResume skips reconnect after explicit user disconnect', () => {
    assertPowerResumeSkipsOnExplicitDisconnect(SOURCE, 'suppressReconnectRef.current');
  });
});

describe('useReticulumRuntime resume-generation cancel (H7)', () => {
  it('onPowerSuspend bumps resumeGenerationRef instead of being a no-op', () => {
    expect(SOURCE).toMatch(
      /const onPowerSuspend = useCallback\(\(\) => \{\s*resumeGenerationRef\.current \+= 1;[\s\S]*?\}, \[\]\);/,
    );
    expect(SOURCE).toMatch(/resumeGenerationRef\.current \+= 1;/);
    // Pause Remote shell/transfer retry storms while asleep.
    expect(SOURCE).toMatch(/useRnshSessionStore\.getState\(\)\.clearAll\(\)/);
    expect(SOURCE).toMatch(/useRncpTransferStore\.getState\(\)\.clearAll\(\)/);
    // Regression: the runtime object used to return a literal no-op for onPowerSuspend.
    expect(SOURCE).not.toMatch(/onPowerSuspend: \(\) => \{\},/);
  });

  it('wires the real onPowerSuspend callback into the returned runtime object', () => {
    expect(SOURCE).toMatch(/restartStack,\s*onPowerSuspend,\s*onPowerResume,/);
  });

  it('connect captures the resume generation before starting the async flight', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toMatch(
      /connectInFlightRef\.current = true;\s*const generation = resumeGenerationRef\.current;\s*const reuseIfRunning = opts\?\.reuseIfRunning \?\? true;\s*const flight = \(async \(\) => \{/,
    );
  });

  it('connect skips applying a stale configured state when superseded by a newer suspend', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toMatch(
      /if \(resumeGenerationRef\.current !== generation\) \{[\s\S]*?return;\s*\}/,
    );
    const guardIndex = connectBody.indexOf('if (resumeGenerationRef.current !== generation)');
    const configuredIndex = connectBody.indexOf("status: 'configured'");
    expect(guardIndex).toBeGreaterThan(-1);
    expect(configuredIndex).toBeGreaterThan(guardIndex);
  });

  it('does not gate the connect failure catch block on the resume generation (unrelated to suspend races)', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    const catchRe = /\} catch \(e\) \{[\s\S]*?connectInFlightRef\.current = false;/;
    const catchBlock = catchRe.exec(connectBody)?.[0];
    expect(catchBlock).toBeDefined();
    expect(catchBlock).not.toContain('resumeGenerationRef');
  });

  it('keeps B1 sticky user-disconnect (suppressReconnectRef) independent of the resume generation', () => {
    const resumeRe = /const onPowerResume = useCallback\([\s\S]*?\}, \[connect\]\);/;
    const resumeBody = resumeRe.exec(SOURCE)?.[0];
    expect(resumeBody).toBeDefined();
    expect(resumeBody).toContain('suppressReconnectRef.current');
    expect(resumeBody).not.toContain('resumeGenerationRef');
  });

  it('onPowerSuspend stops the sidecar when an enabled BLE RNode is configured', () => {
    expect(SOURCE).toMatch(/powerSuspendHadBleRnodeRef/);
    expect(SOURCE).toMatch(/isReticulumBleRnodeInterfaceRow\(row\)/);
    const suspendRe = /const onPowerSuspend = useCallback\([\s\S]*?\}, \[\]\);/;
    const suspendBody = suspendRe.exec(SOURCE)?.[0];
    expect(suspendBody).toBeDefined();
    expect(suspendBody).toContain('electronAPI.reticulum.stop()');
    expect(suspendBody).toContain('powerSuspendHadBleRnodeRef.current = hadBleRnode');
  });

  it('onPowerResume forces reuseIfRunning false after BLE RNode suspend', () => {
    const resumeRe = /const onPowerResume = useCallback\([\s\S]*?\}, \[connect\]\);/;
    const resumeBody = resumeRe.exec(SOURCE)?.[0];
    expect(resumeBody).toBeDefined();
    expect(resumeBody).toContain('reuseIfRunning: !forceFresh');
    expect(resumeBody).toContain('powerSuspendHadBleRnodeRef.current');
  });

  it('latches bleBondRemoved to pause LoRa GATT and set bond-desync sticky flag', () => {
    expect(SOURCE).toMatch(/setReticulumBleBondDesyncActive\(true\)/);
    expect(SOURCE).toMatch(/releaseGattBleCentral\(\)/);
    expect(SOURCE).toMatch(/prepareReticulumBleRnodeConnect\(\)/);
    expect(SOURCE).toMatch(/status\.interfaceIssueAlert\?\.bleBondRemoved/);
    // Hold application is tracked separately so BleLtkDesync WS cannot skip the lease.
    expect(SOURCE).toContain('bondRecoveryHoldAppliedRef');
    expect(SOURCE).toContain('bondRecoveryGenerationRef');
    expect(SOURCE).toMatch(/const firstLatch = !bondRecoveryHoldAppliedRef\.current/);
    expect(SOURCE).toMatch(/releaseReticulumBleRnodeConnect\(\{\s*notify:\s*false\s*\}\)/);
  });

  it('wires LXMF send rekey with replacesMessageHash for pending orphan cleanup', () => {
    expect(SOURCE).toMatch(/shouldDeletePriorReticulumOutboundHash\(pendingId, hash\)/);
    expect(SOURCE).toMatch(
      /replacesMessageHash[\s\S]*?ingestReticulumLxmfPayloadWithSideEffects\([\s\S]*?replacesMessageHash/,
    );
  });
});

describe('useReticulumRuntime RMAP discovery map', () => {
  it('routes rmap.discovery WS events through setDiscovered', () => {
    expect(SOURCE).toMatch(
      /evt\.type === 'rmap\.discovery'[\s\S]*?setDiscovered\(normalizeRmapDiscoveryRows\(p\.discovered\)\)/,
    );
  });

  it('clears discovery map and peer store on disconnect and sidecar stop', () => {
    expect(SOURCE).toContain('clearReticulumSessionStores()');
    const tearDownRe =
      /const tearDownFromSidecarStop = useCallback\([\s\S]*?\}, \[[^\]]*syncConnectionStore[^\]]*\]\);/;
    const tearDownBody = tearDownRe.exec(SOURCE)?.[0];
    expect(tearDownBody).toMatch(/clearReticulumSessionStores\(\)/);
  });
});

describe('useReticulumRuntime peer refresh WS routing', () => {
  it('uses reticulumSidecarEventRefreshActions for peer vs diagnostics scheduling', () => {
    expect(SOURCE).toContain('reticulumSidecarEventRefreshActions');
    expect(SOURCE).toContain('scheduleFullPeerRefresh');
    expect(SOURCE).toMatch(
      /const refreshActions = reticulumSidecarEventRefreshActions\(evt\.type\);/,
    );
    expect(SOURCE).toMatch(/if \(refreshActions\.peers\) \{[\s\S]*?scheduleFullPeerRefresh\(\)/);
    expect(SOURCE).toMatch(
      /else if \(refreshActions\.diagnostics\) \{[\s\S]*?scheduleDebouncedDiagnosticsRefresh\(\)/,
    );
  });

  it('does not schedule full peer refresh for stats_update or interface.state inline', () => {
    expect(SOURCE).not.toMatch(/evt\.type === 'stats_update'[\s\S]{0,200}?scheduleFullPeerRefresh/);
    expect(SOURCE).not.toMatch(
      /evt\.type === 'interface\.state'[\s\S]{0,200}?scheduleFullPeerRefresh/,
    );
  });

  it('applies optimistic peer patches on announce without mandating full refresh', () => {
    expect(SOURCE).toContain('applyReticulumAnnounceReceivedOptimistic(evt.payload)');
    expect(SOURCE).toContain('applyReticulumPeersUpdatedPatches');
    expect(SOURCE).toContain('peersUpdatedRequiresFullRefresh');
    const announceBlock =
      /if \(evt\.type === 'announce\.received'\) \{[\s\S]{0,400}?requestChatOutboxDrain/.exec(
        SOURCE,
      )?.[0];
    expect(announceBlock).toBeTruthy();
    expect(announceBlock).not.toContain('scheduleFullPeerRefresh');
  });
});

describe('useReticulumRuntime contact → nodeStore label preservation', () => {
  it('applies contact nodes via buildReticulumContactNodeSlice with unchanged bail', () => {
    expect(SOURCE).toContain('buildReticulumContactNodeSlice');
    expect(SOURCE).toContain('contactNodeSliceUnchanged');
    expect(SOURCE).toMatch(/history:\s*history\.values\(\)/);
    expect(SOURCE).toMatch(/if \(contactNodeSliceUnchanged\(prior,\s*nextSlice\)\) return s/);
  });
});

describe('useReticulumRuntime background resume refresh', () => {
  it('re-checks eligibility inside deferred onRefresh and rearms the interface poll without duplicate diagnostics', () => {
    expect(SOURCE).toContain('rearmLocalInterfacePollRef');
    const resumeStart = SOURCE.indexOf(
      'One coalesced full refresh when the window becomes visible',
    );
    expect(resumeStart).toBeGreaterThan(-1);
    const resumeBody = SOURCE.slice(resumeStart, resumeStart + 2400);
    expect(resumeBody).toMatch(
      /onRefresh:\s*\(\)\s*=>\s*\{[\s\S]*?shouldRunReticulumExpensiveBackgroundWork\(\)/,
    );
    expect(resumeBody).toContain('isReticulumProtocolVisible()');
    expect(resumeBody).toContain('shouldRunReticulumForegroundResumeRefresh()');
    expect(resumeBody).toContain('rearmLocalInterfacePollRef.current?.({ skipDiagnostics: true })');
    expect(SOURCE).toContain('!opts?.skipDiagnostics');
  });

  it('does not register duplicate inline announce/peers_updated/stack_restart_requested handlers', () => {
    const announceMatches = SOURCE.match(/evt\.type === 'announce\.received'/g) ?? [];
    const peersMatches = SOURCE.match(/evt\.type === 'peers_updated'/g) ?? [];
    const restartMatches = SOURCE.match(/evt\.type === 'stack_restart_requested'/g) ?? [];
    expect(announceMatches).toHaveLength(1);
    expect(peersMatches).toHaveLength(1);
    expect(restartMatches).toHaveLength(1);
  });

  it('skips scheduled full peer refreshes while hidden and gates off-protocol diagnostics', () => {
    const start = SOURCE.indexOf('const scheduleFullPeerRefresh = useCallback(');
    expect(start).toBeGreaterThan(-1);
    const body = SOURCE.slice(start, start + 1200);
    expect(body).toContain('shouldRunReticulumExpensiveBackgroundWork()');
    expect(body).toContain('isReticulumProtocolVisible()');
  });
});

describe('useReticulumRuntime chat LXMF send timeout wiring', () => {
  it('maps IPC send timeout and proxy readiness errors via shared humanize', () => {
    expect(SOURCE).toContain('withReticulumIpcSendDeadline');
    expect(SOURCE).toContain('isReticulumIpcSendTimeout');
    expect(SOURCE).toContain('reticulumProxyErrorToI18nKey');
    expect(SOURCE).toContain("i18n.t('chatPanel.reticulumSendTimeout')");
    expect(SOURCE).toMatch(/withReticulumIpcSendDeadline\(\s*[\s\S]*?proxyPost\(/);
  });

  it('bounds LXMF reaction sends with the same IPC deadline', () => {
    expect(SOURCE).toMatch(
      /withReticulumIpcSendDeadline\(\s*[\s\S]*?proxyPost\('\/api\/v1\/lxmf\/reaction'/,
    );
    expect(SOURCE).toMatch(/res\?\.ok === false/);
  });
});

describe('useReticulumRuntime outbound delivery persistence', () => {
  it('persists Completes/Fails via applyReticulumOutboundDeliveryStatus', () => {
    expect(SOURCE).toMatch(
      /evt\.type === 'lxmf_outbound_status'[\s\S]*?const activeIdentityId = identityIdRef\.current;[\s\S]*?applyReticulumOutboundDeliveryStatus\(activeIdentityId, p\.message_hash, p\.status,\s*\{\s*sentVia: p\.sent_via,\s*deliveryMethod: p\.delivery_method,\s*deliveryAttempts: p\.delivery_attempts,\s*error: p\.error,\s*\}\)/,
    );
  });

  it('flushes buffered early delivery status after LXMF hash rename', () => {
    expect(SOURCE).toMatch(/flushPendingReticulumOutboundDeliveryStatus\(identityId, hash\)/);
  });

  it('skips link-timeout failure bridge when PN cascade is available', () => {
    expect(SOURCE).toContain('shouldApplyLinkDeliveryTimeoutFailureBridge');
    expect(SOURCE).toMatch(
      /shouldApplyLinkDeliveryTimeoutFailureBridge\(\s*propState\.nodes,\s*propState\.preferredId,\s*readReticulumPropagationMode\(\),\s*propState\.discovered,\s*propState\.autoBlacklist,\s*\)/,
    );
    expect(SOURCE).toContain('propagationHydratedForBridgeRef');
    expect(SOURCE).toContain('identityIdRef');
    expect(SOURCE).toMatch(/if \(!applyBridge\) \{/);
    expect(SOURCE).toContain('cascade eligible');
    expect(SOURCE).toContain('propagation hydrate failed/uncertain');
    expect(SOURCE).toContain('shouldSkipLinkTimeoutDest');
    expect(SOURCE).toContain('markLinkTimeoutDestProcessed');
    expect(SOURCE).toContain('clearLinkTimeoutDestProcessed');
    expect(SOURCE).toMatch(
      /markLinkTimeoutDestProcessed\(\s*processedLinkTimeoutDestsRef\.current,\s*destinationHash,\s*\)/,
    );
    expect(SOURCE).toMatch(
      /clearLinkTimeoutDestProcessed\(processedLinkTimeoutDestsRef\.current, destination\)/,
    );
    expect(SOURCE).toMatch(/failReticulumSendingOutboundToDestHash\(/);
  });

  it('aborts link-timeout bridge after delayed hydrate when generation is stale', () => {
    expect(SOURCE).toContain('linkTimeoutBridgeGenerationRef');
    expect(SOURCE).toMatch(/const bridgeGeneration = linkTimeoutBridgeGenerationRef\.current/);
    expect(SOURCE).toContain('generation stale after hydrate');
    // Generation bumps on identity change, tearDown, and disconnect.
    const bumps = SOURCE.match(/linkTimeoutBridgeGenerationRef\.current \+= 1/g) ?? [];
    expect(bumps.length).toBeGreaterThanOrEqual(3);
  });

  it('wires propagation store + sidecar health into Reticulum diagnostics', () => {
    expect(SOURCE).toMatch(/sidecarUnhealthySince:\s*sidecarStatus\.unhealthySince/);
    expect(SOURCE).toMatch(/useReticulumPropagationStore\.subscribe/);
    expect(SOURCE).toMatch(/RETICULUM_PROPAGATION_SYNC_STALL_MS \+ 1_000/);
    expect(SOURCE).toMatch(/status\.healthy === false/);
    expect(SOURCE).toMatch(/activePropagationSyncAttemptAt/);
  });

  it('marks stale outbound with RETICULUM_STALE_OUTBOUND_MS (not a 5-minute override)', () => {
    expect(SOURCE).toContain('RETICULUM_STALE_OUTBOUND_MS');
    expect(SOURCE).toMatch(
      /markStaleReticulumOutboundMessages\(identityId, RETICULUM_STALE_OUTBOUND_MS\)/,
    );
    expect(SOURCE).toMatch(
      /markStaleReticulumOutboundInStore\(identityId, RETICULUM_STALE_OUTBOUND_MS\)/,
    );
    expect(SOURCE).not.toMatch(
      /markStaleReticulumOutboundMessages\(identityId, 5 \* MS_PER_MINUTE\)/,
    );
  });

  it('guards queueStatus updates with queueRefreshGeneration across disconnect', () => {
    expect(SOURCE).toContain('queueRefreshGenerationRef');
    // Each refresh takes a new monotonic id so only the latest write may land.
    expect(SOURCE).toMatch(
      /const refreshLocalInterfacesFromSidecar = useCallback\(async \(\) => \{[\s\S]*?const generation = \+\+queueRefreshGenerationRef\.current;[\s\S]*?if \(generation !== queueRefreshGenerationRef\.current\)/,
    );
    expect(SOURCE).toMatch(
      /const generation = \+\+queueRefreshGenerationRef\.current;[\s\S]*?if \(cancelled\) return;[\s\S]*?generation !== queueRefreshGenerationRef\.current[\s\S]*?scheduleNextPoll/,
    );
    // Disconnect + tearDown also bump generation before clearing queue state.
    const bumps = SOURCE.match(/queueRefreshGenerationRef\.current \+= 1/g) ?? [];
    expect(bumps.length).toBeGreaterThanOrEqual(2);
    const disconnectBody = extractUseCallbackBody(SOURCE, 'disconnect');
    expect(disconnectBody).toMatch(
      /queueRefreshGenerationRef\.current \+= 1;[\s\S]*?setQueueStatus\(null\)/,
    );
  });
});

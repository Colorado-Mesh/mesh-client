// @vitest-environment jsdom
/**
 * Source contract tests for useMeshtasticRuntime reconnect hardening.
 *
 * Full renderHook integration of useMeshtasticRuntime requires extensive BLE/MQTT/IPC
 * mocking; these tests lock reconnect invariants (suspend backoff, generation bump, RF
 * verify order, exhaustion cleanup) cheaply. Prefer behavioral tests for new features;
 * extend contracts only for regression-critical wiring.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createBleReconnectExhaustLatch,
  prepareNobleYieldReleasedReconnectNudge,
  shouldSkipBleReconnectAfterExhaustion,
} from '../lib/bleReconnectExhaustLatch';
import {
  assertPowerResumeSkipsOnExplicitDisconnect,
  extractBalancedBlock,
  extractUseCallbackBody,
  loadRendererLibSource,
  loadRuntimeSource,
} from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshtasticRuntime.ts');
const ATTEMPT_RUNNER = loadRendererLibSource('loraRfReconnectAttempt.ts');
const TEST_DIR = import.meta.dirname ?? __dirname;

describe('useMeshtasticRuntime reconnect hardening (regression)', () => {
  it('uses suspend-aware delayUnlessSuspended for reconnect backoff', () => {
    expect(SOURCE).toContain('runLoraRfReconnectAttempt');
    expect(ATTEMPT_RUNNER).toContain('delayUnlessSuspended');
    expect(ATTEMPT_RUNNER).toMatch(/delayResult === 'suspended'/);
  });

  it('normalizes reconnect UI to disconnected when backoff aborts due to suspend', () => {
    expect(ATTEMPT_RUNNER).toMatch(
      /if \(delayResult === 'suspended'\) \{[\s\S]*?setDisconnectedUi\(\{ connectionLoss: true \}\)/,
    );
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('setDisconnectedUi');
    expect(reconnectBody).toMatch(/status: 'disconnected'[\s\S]*?connectionLoss: true/);
  });

  it('restarts reconnect when disconnect fires during an in-flight reconnect', () => {
    expect(SOURCE).toMatch(/Connection lost during reconnect — restarting reconnect cycle/);
    expect(SOURCE).toMatch(/reconnectGenerationRef\.current \+= 1/);
  });

  it('verifies GATT RF link after configure, not before open (disconnect must allow fresh connect)', () => {
    expect(SOURCE).toContain('verifyGattRfLink');
    expect(SOURCE).toContain('RF link lost after reconnect configure');
    expect(SOURCE).not.toContain('RF link not ready before reconnect open');
  });

  it('cleans up device and watchdog when reconnect budget is exhausted', () => {
    expect(ATTEMPT_RUNNER).toContain('rfMaxReconnectAttemptsForTransport');
    expect(ATTEMPT_RUNNER).toContain('markExhausted()');
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('onExhausted:');
    expect(reconnectBody).toContain('cleanupSubscriptions()');
    expect(reconnectBody).toContain('stopWatchdog()');
    expect(reconnectBody).toContain('deviceRef.current = null');
    expect(SOURCE).toContain('escalateSerialReconnectExhaustion');
    expect(SOURCE).toContain('serialNeedsReselect');
    expect(SOURCE).toContain('registerMeshtasticSerialDisconnectTarget');
    expect(SOURCE).toContain('startSerialRediscovery');
    expect(SOURCE).toContain('captureSerialIdentityForRediscovery');
  });

  it('latches BLE reconnect exhausted; late lost skips; lease release clears for one nudge', () => {
    const latch = createBleReconnectExhaustLatch();
    latch.markExhausted();
    expect(
      shouldSkipBleReconnectAfterExhaustion({
        bleExhausted: latch.isExhausted(),
        isReconnecting: false,
      }),
    ).toBe(true);
    expect(
      prepareNobleYieldReleasedReconnectNudge({
        latch,
        isReconnecting: false,
        bleConnectInProgress: false,
      }),
    ).toBe('nudge');
    expect(latch.isExhausted()).toBe(false);
    expect(SOURCE).toContain('prepareNobleYieldReleasedReconnectNudge');
    expect(SOURCE).toMatch(
      /onExhausted:[\s\S]*?params\.type === 'ble'[\s\S]*?meshtasticBleReconnectExhaustedRef\.current\.markExhausted\(\)/,
    );
    expect(SOURCE).toMatch(/skip reconnect \(BLE budget exhausted\)/);
    expect(SOURCE).toMatch(/Noble BLE disconnected — skip reconnect \(BLE budget exhausted\)/);
    expect(SOURCE).not.toMatch(/Noble BLE yield released — skip nudge \(BLE budget exhausted\)/);
  });

  it('clears reconnect refs in handleRfConnectFailure', () => {
    const failureBlock = extractUseCallbackBody(SOURCE, 'handleRfConnectFailure');
    expect(failureBlock.length).toBeGreaterThan(0);
    expect(failureBlock).toContain('isReconnectingRef.current = false');
    expect(failureBlock).toContain('reconnectGenerationRef.current += 1');
    expect(failureBlock).toContain('clearMeshtasticConfigureState()');
    expect(failureBlock).toContain('connectionParamsRef.current.serialPort = null');
    expect(failureBlock).not.toContain('connectionParamsRef.current = null');
  });

  it('preserves BLE connection params in handleRfConnectFailure for lease-yield reconnect', () => {
    const failureBlock = extractUseCallbackBody(SOURCE, 'handleRfConnectFailure');
    expect(failureBlock).not.toContain('connectionParamsRef.current = null');
    expect(SOURCE).toMatch(
      /onBleLeaseReleased[\s\S]*?connectionParamsRef\.current\?\.type !== 'ble'/,
    );
  });

  it('serial disconnect registration requires a live device or driver session', () => {
    expect(SOURCE).toMatch(
      /isSerialConnected:\s*\(\)\s*=>[\s\S]*?connectionParamsRef\.current\?\.type === 'serial'[\s\S]*?meshtasticDriverConnectedRef\.current/,
    );
  });

  it('clears configure phase on reconnect attempt error', () => {
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toMatch(/onAttemptError:[\s\S]*?clearMeshtasticConfigureState\(\)/);
  });

  it('clears configure phase in requestRefresh finally', () => {
    const refreshBody = extractUseCallbackBody(SOURCE, 'requestRefresh');
    expect(refreshBody).toMatch(/finally[\s\S]*?clearMeshtasticConfigureState\(\)/);
  });

  it('exports power suspend/resume handlers for usePowerRecovery', () => {
    expect(SOURCE).toContain('onPowerSuspend');
    expect(SOURCE).toContain('onPowerResume');
    expect(SOURCE).toContain('rehydrateMeshtasticConnectionParamsFromStorage');
    expect(SOURCE).toContain('handleConnectionLost safeDisconnect');
    expect(SOURCE).toContain('meshtasticExplicitDisconnectRef');
  });

  it('rehydrates connection params from storage on GATT disconnect when ref is empty', () => {
    expect(SOURCE).toContain('onGattDisconnected');
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?rehydrateMeshtasticConnectionParamsFromStorage[\s\S]*?handleConnectionLostRef\.current\(\)/,
    );
  });

  it('logs at debug when BLE adapter lease release nudges reconnect', () => {
    expect(SOURCE).toMatch(/nobleYieldReconnectNudgeRef\.current = true/);
    expect(SOURCE).toContain('BLE_ADAPTER_LEASE_RELEASED_EVENT');
    expect(SOURCE).toMatch(
      /onBleLeaseReleased[\s\S]*?Noble BLE yield released — nudging Meshtastic reconnect/,
    );
  });

  it('skips lease-release nudge when Meshtastic is configured and connected', () => {
    expect(SOURCE).toMatch(
      /onBleLeaseReleased[\s\S]*?meshtasticDriverConnectedRef\.current && deviceConfiguredRef\.current[\s\S]*?return;/,
    );
  });

  it('skips lease-release nudge when reconnect is already in progress', () => {
    expect(SOURCE).toMatch(
      /prepareNobleYieldReleasedReconnectNudge\(\{[\s\S]*?isReconnecting: isReconnectingRef\.current[\s\S]*?bleConnectInProgress: bleConnectInProgressRef\.current/,
    );
    expect(SOURCE).toMatch(
      /nudge === 'skip-in-progress'[\s\S]*?skip nudge \(reconnect in progress\)/,
    );
  });

  it('defers GATT disconnect reconnect while intentional BLE connect is in progress', () => {
    expect(SOURCE).toContain('bleConnectInProgressRef');
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?bleConnectInProgressRef\.current[\s\S]*?defer reconnect until connect settles/,
    );
  });

  it('defers GATT disconnect during reconnect open/configure (single-flight)', () => {
    expect(SOURCE).toContain('reconnectConnectInFlightRef');
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?reconnectConnectInFlightRef\.current[\s\S]*?defer reconnect until connect settles/,
    );
  });

  it('ignores GATT disconnect from its own reconnect teardown/backoff (#1142)', () => {
    const start = SOURCE.indexOf('window.electronAPI.onGattDisconnected(');
    expect(start).toBeGreaterThan(-1);
    const body = extractBalancedBlock(SOURCE, SOURCE.indexOf('{', start));
    const skipIdx = body.indexOf(
      'if (isReconnectingRef.current && !reconnectConnectInFlightRef.current)',
    );
    const lostIdx = body.indexOf('handleConnectionLostRef.current()');
    expect(skipIdx).toBeGreaterThan(-1);
    expect(lostIdx).toBeGreaterThan(skipIdx);
    expect(body.slice(skipIdx, lostIdx)).toMatch(
      /reconnect owner teardown in progress[\s\S]*?return;/,
    );
  });

  it('reconnect open uses connectInFlight single-flight guards (MeshCore parity)', () => {
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('connectInFlight:');
    expect(ATTEMPT_RUNNER).toContain('connectInFlight.set(true)');
    expect(ATTEMPT_RUNNER).toContain('skip overlapping open');
  });

  it('bounds every reconnect open+configure with BLE_RECONNECT_ATTEMPT_BUDGET_MS', () => {
    expect(ATTEMPT_RUNNER).toContain('BLE_RECONNECT_ATTEMPT_BUDGET_MS');
    expect(ATTEMPT_RUNNER).toContain('raceWithDeadline');
    expect(ATTEMPT_RUNNER).toContain('Reconnect attempt timed out after');
    expect(ATTEMPT_RUNNER).toContain('attemptActive');
    expect(SOURCE).toContain('runLoraRfReconnectAttempt');
  });

  it('detaches wire subscriptions when a reconnect attempt times out (CodeRabbit #792)', () => {
    // wireSubscriptions() runs synchronously right after open, well before the deadline can
    // fire, so a timed-out attempt leaves the loss-watch listener and wrapped toDevice stream
    // live against the now-abandoned device unless the deadline's own catch block detaches them
    // too — lateTransport.cleanup() alone only tears down the driver/transport, not those.
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    const cleanupIdx = reconnectBody.indexOf('await lateTransport.cleanup(failedDriverIdentity);');
    expect(cleanupIdx).toBeGreaterThan(-1);
    const afterCleanup = reconnectBody.slice(cleanupIdx, cleanupIdx + 500);
    expect(afterCleanup).toContain('cleanupSubscriptions();');
  });

  it('disconnects late-opened transport when reconnect attempt is inactive or superseded', () => {
    expect(ATTEMPT_RUNNER).toContain('createBleReconnectTransportCleanup');
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('lateTransport.cleanup(opened.driverIdentityId)');
    expect(reconnectBody).toMatch(
      /lateTransport\.cleanup\(opened\.driverIdentityId\);\s*throw new Error\('Reconnect superseded after open'\)/,
    );
    expect(reconnectBody).toMatch(
      /lateTransport\.cleanup\(opened\.driverIdentityId\);\s*throw new Error\('Reconnect superseded before configure'\)/,
    );
  });

  it('cleans up transport when RF link is lost after reconnect configure', () => {
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toMatch(
      /lateTransport\.cleanup\(opened\.driverIdentityId\);\s*throw new Error\('RF link lost after reconnect configure'\)/,
    );
  });

  it('defers starting reconnect while open+configure is already in flight', () => {
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    expect(lostBody).toContain('reconnectConnectInFlightRef.current');
    expect(lostBody).toContain('defer reconnect until in-flight open settles');
  });

  // Source contract (not full runtime lifecycle): useMeshtasticRuntime reconnect wiring is
  // covered by source contracts per AGENTS.md; full renderHook + BLE/driver mocks are out of scope.
  it('disconnects before cleanupSubscriptions so toDevice stays defined during safeDisconnect', () => {
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    const driverIdentityIdx = lostBody.indexOf(
      'meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current',
    );
    const safeDisconnectIdx = lostBody.indexOf('safeDisconnect(staleDevice)');
    const cleanupIdx = lostBody.indexOf('cleanupSubscriptions()');
    expect(driverIdentityIdx).toBeGreaterThanOrEqual(0);
    expect(safeDisconnectIdx).toBeGreaterThan(driverIdentityIdx);
    expect(cleanupIdx).toBeGreaterThan(safeDisconnectIdx);
  });

  it('handleConnectionLost clears MQTT radio session after deviceRef null (rf:none)', () => {
    // MQTT often stays connected across BLE/serial link-loss; without rf:none the prior
    // radio's channelNameToIndex / PSKs can mis-file LongFast until the next configure.
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    const deviceNullIdx = lostBody.indexOf('deviceRef.current = null');
    const myNodeClearIdx = lostBody.indexOf('myNodeNumRef.current = 0');
    const pushIdx = lostBody.indexOf('pushMqttChannelKeys()');
    expect(deviceNullIdx).toBeGreaterThanOrEqual(0);
    expect(myNodeClearIdx).toBeGreaterThan(deviceNullIdx);
    expect(pushIdx).toBeGreaterThan(myNodeClearIdx);
    expect(pushIdx).toBeLessThan(lostBody.indexOf('cleanupSubscriptions()'));
  });

  it('flushes deferred reconnects after non-BLE reconnect attempts settle', () => {
    expect(ATTEMPT_RUNNER).toContain('bleConnectInProgress?.set(false)');
    expect(ATTEMPT_RUNNER).toContain('deferredReconnect.get()');
    expect(ATTEMPT_RUNNER).toContain('scheduleAttempt()');
    expect(ATTEMPT_RUNNER).not.toContain('handleConnectionLostRef.current()');
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('scheduleMeshtasticReconnectAttemptRef.current()');
    expect(reconnectBody).toContain('bleConnectInProgress:');
  });

  it('handleConnectionLost defers when cycle already active (single-owner controller)', () => {
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    expect(lostBody).toContain('onLinkLost()');
    expect(lostBody).toContain('shouldStartOwner');
    expect(lostBody).toMatch(
      /if \(!linkLost\.shouldStartOwner\) \{[\s\S]*?return;[\s\S]*?scheduleMeshtasticReconnectAttemptRef/,
    );
    expect(SOURCE).toContain('createRfReconnectController');
  });

  it('handleConnectionLost returns early on explicit user disconnect', () => {
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    expect(lostBody).toMatch(
      /if \(meshtasticExplicitDisconnectRef\.current\) \{[\s\S]*?skip reconnect \(user disconnect\)/,
    );
    const explicitIdx = lostBody.indexOf('meshtasticExplicitDisconnectRef.current');
    const onLinkLostIdx = lostBody.indexOf('onLinkLost()');
    expect(explicitIdx).toBeGreaterThanOrEqual(0);
    expect(onLinkLostIdx).toBeGreaterThan(explicitIdx);
  });

  it('attemptReconnect marks controller exhausted and re-enters via onLinkLost after serial rediscovery', () => {
    expect(ATTEMPT_RUNNER).toContain('markExhausted()');
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toMatch(
      /startSerialRediscovery\(\{[\s\S]*?onFound:[\s\S]*?onLinkLost\(\)[\s\S]*?scheduleMeshtasticReconnectAttemptRef\.current\(\)/,
    );
    expect(reconnectBody).not.toMatch(
      /startSerialRediscovery\(\{[\s\S]*?onFound:[\s\S]*?void attemptReconnectRef\.current\(\)/,
    );
  });

  it('cancels controller on suspend, manual disconnect, and connect replacement', () => {
    const suspendBody = extractUseCallbackBody(SOURCE, 'onPowerSuspend');
    expect(suspendBody).toContain('meshtasticRfReconnectRef.current.cancel()');
    const finalizeBody = extractUseCallbackBody(SOURCE, 'finalizeDriverDisconnect');
    expect(finalizeBody).toContain('meshtasticRfReconnectRef.current.cancel()');
    const prepareBody = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(prepareBody).toContain('meshtasticRfReconnectRef.current.cancel()');
  });

  it('coalesces reconnect attempt schedules via scheduleOwner', () => {
    expect(SOURCE).toContain('scheduleMeshtasticReconnectAttempt');
    expect(SOURCE).toContain('meshtasticRfReconnectRef');
    const scheduleBody = extractUseCallbackBody(SOURCE, 'scheduleMeshtasticReconnectAttempt');
    expect(scheduleBody).toContain('scheduleOwner');
    expect(scheduleBody).toContain('getReticulumBleBondDesyncActive()');
    expect(scheduleBody).toContain('meshtasticRfReconnectRef.current.cancel()');
    expect(scheduleBody).toContain('attemptReconnectRef.current()');
    expect(SOURCE).toMatch(
      /useLayoutEffect\(\(\) => \{\s*scheduleMeshtasticReconnectAttemptRef\.current = scheduleMeshtasticReconnectAttempt;\s*\}, \[scheduleMeshtasticReconnectAttempt\]\)/,
    );
  });

  it('attemptReconnect exits cleanly on delay abort without clobbering active connect or clean disconnect UI', () => {
    const abortedBlock = ATTEMPT_RUNNER.slice(
      ATTEMPT_RUNNER.indexOf("if (delayResult === 'aborted'"),
      ATTEMPT_RUNNER.indexOf("if (delayResult === 'suspended'"),
    );
    expect(abortedBlock).toContain('flushDeferredOrEnd');
    expect(abortedBlock).not.toContain('setDisconnectedUi');
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toMatch(/s\.status === 'reconnecting'[\s\S]*?status: 'disconnected'/);
  });

  it('attemptReconnect delay abort flushes deferred restart', () => {
    expect(ATTEMPT_RUNNER).toMatch(
      /delayResult === 'aborted'[\s\S]*?deferredReconnect\.get\(\)[\s\S]*?scheduleAttempt\(\)/,
    );
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('deferredReconnect:');
    expect(reconnectBody).toContain('scheduleMeshtasticReconnectAttemptRef.current()');
  });

  it('checks reconnect generation before open, wire, and configure', () => {
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('Reconnect superseded before open');
    expect(reconnectBody).toContain('Reconnect superseded after open');
    expect(reconnectBody).toContain('Reconnect superseded before configure');
    expect(reconnectBody).toContain('Reconnect superseded during configure');
  });

  it('wires isBleReconnectAttemptActive from isReconnectingRef only (not in-flight alone)', () => {
    // DeviceConfiguring arm/skip is asserted in meshtasticRuntimeWireEffects.post-reboot.test.ts
    expect(SOURCE).toMatch(/isBleReconnectAttemptActive:\s*\(\)\s*=>\s*isReconnectingRef\.current/);
    expect(SOURCE).not.toMatch(
      /isBleReconnectAttemptActive:\s*\(\)\s*=>\s*isReconnectingRef\.current \|\| reconnectConnectInFlightRef/,
    );
    expect(SOURCE).toContain('reconnectConnectInFlightRef.current = false');
    const prepareBody = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(prepareBody).toContain('reconnectConnectInFlightRef.current = false');
    const wireSource = readFileSync(
      join(TEST_DIR, '../lib/meshtastic/meshtasticRuntimeWireEffects.ts'),
      'utf-8',
    );
    expect(wireSource).toContain('!isBleReconnectAttemptActive()');
    expect(wireSource).toMatch(
      /configure stall timeout \(\$\{type\} [\s\S]*?handleConnectionLostRef\.current\(\)/,
    );
    expect(wireSource).toMatch(
      /status === DeviceStatusEnum\.DeviceConfiguring &&\s*\(type === 'ble' \|\| type === 'serial'\)/,
    );
  });

  it('guards attachRfSession against reconnect generation supersession before wire', () => {
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    expect(attachBody).toMatch(
      /attemptGeneration \?\? reconnectGenerationRef\.current[\s\S]*?reconnectGenerationRef\.current !== generation[\s\S]*?cleanupSupersededAttachAttempt\(activeDevice\)[\s\S]*?MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE[\s\S]*?deviceRef\.current = activeDevice/,
    );
  });

  it('connect and connectAutomatic skip full failure teardown when attach is superseded', () => {
    expect(SOURCE).toContain('isMeshtasticAttachSupersededError');
    expect(SOURCE).toContain('cleanupStaleOpenedOnAttachSuperseded');
    expect(SOURCE).toContain('cleanupSupersededAttachAttempt');
    expect(SOURCE).toContain('resolveSupersededAttemptLiveOwner');
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    const connectSuperseded =
      /if \(isMeshtasticAttachSupersededError\(err\)\) \{[\s\S]*?\n {8}\}/.exec(connectBody)?.[0];
    expect(connectSuperseded).toBeTruthy();
    expect(connectSuperseded).toContain('cleanupStaleOpenedOnAttachSuperseded(opened)');
    expect(connectSuperseded).toContain('settleBleSideEffects = false');
    expect(connectSuperseded).toContain('return;');
    expect(connectSuperseded).not.toContain('handleRfConnectFailure');
    expect(connectSuperseded).not.toContain('connectSucceeded = true');
    expect(connectBody).toMatch(/type === 'ble' && settleBleSideEffects/);
    expect(connectBody).not.toMatch(
      /type === 'ble' \|\| reconnectGenerationRef\.current === attemptGeneration/,
    );
    expect(connectBody).toMatch(
      /isMeshtasticAttachSupersededError\(err\)[\s\S]*?return;[\s\S]*?handleRfConnectFailure/,
    );
    const autoBody = extractUseCallbackBody(SOURCE, 'connectAutomatic');
    const autoSuperseded =
      /if \(isMeshtasticAttachSupersededError\(err\)\) \{[\s\S]*?\n {8}\}/.exec(autoBody)?.[0];
    expect(autoSuperseded).toBeTruthy();
    expect(autoSuperseded).toContain('cleanupStaleOpenedOnAttachSuperseded(opened)');
    expect(autoSuperseded).toContain('settleBleSideEffects = false');
    expect(autoSuperseded).toContain('return;');
    expect(autoSuperseded).not.toContain('handleRfConnectFailure');
    expect(autoBody).toMatch(/type === 'ble' && settleBleSideEffects/);
    expect(autoBody).toMatch(
      /isMeshtasticAttachSupersededError\(err\)[\s\S]*?return;[\s\S]*?handleRfConnectFailure/,
    );
    const staleCleanup = extractUseCallbackBody(SOURCE, 'cleanupStaleOpenedOnAttachSuperseded');
    expect(staleCleanup).toContain('cleanupSupersededAttachAttempt(opened.device)');
    expect(staleCleanup).not.toContain('connectionDriver.disconnect');
    const attachAttemptCleanup = extractUseCallbackBody(SOURCE, 'cleanupSupersededAttachAttempt');
    expect(attachAttemptCleanup).toMatch(
      /resolveSupersededAttemptLiveOwner\(deviceRef\.current, attemptDevice, true\)/,
    );
    expect(attachAttemptCleanup).toContain(
      'cleanupSupersededStaleOpenedDevice(liveOwner, attemptDevice)',
    );
    expect(attachAttemptCleanup).toMatch(/deviceRef\.current === attemptDevice/);
  });

  it('attachRfSession maps configure failure to superseded only in the configure catch', () => {
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    const configureCatch =
      /await configureMeshtasticDeviceWithRetry\([\s\S]*?catch \(err\) \{[\s\S]*?\n {6}\}/.exec(
        attachBody,
      )?.[0];
    expect(configureCatch).toBeTruthy();
    expect(configureCatch).toContain('attachConfigureFailureAction');
    expect(configureCatch).toContain('MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE');
    expect(configureCatch).toContain('throw err');
  });

  it('attachRfSession configures outside the node-hydrate IIFE (#895)', () => {
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    const voidMarker = 'void (async () => {';
    let hydrateIifeEnd = -1;
    for (let searchFrom = 0; searchFrom < attachBody.length;) {
      const voidIdx = attachBody.indexOf(voidMarker, searchFrom);
      if (voidIdx === -1) break;
      const braceIdx = attachBody.indexOf('{', voidIdx);
      expect(braceIdx).toBeGreaterThan(voidIdx);
      const body = extractBalancedBlock(attachBody, braceIdx);
      if (body.includes('loadMeshtasticNodeMapFromDb')) {
        // Closing `}` of the IIFE body, then `)();`
        const afterBrace = braceIdx + 1 + body.length;
        expect(attachBody.slice(afterBrace, afterBrace + 5)).toMatch(/^\}\)\(\);/);
        hydrateIifeEnd = attachBody.indexOf(';', afterBrace) + 1;
        break;
      }
      searchFrom = voidIdx + 1;
    }
    expect(hydrateIifeEnd).toBeGreaterThan(0);
    const configureIdx = attachBody.indexOf(
      'await configureMeshtasticDeviceWithRetry',
      hydrateIifeEnd,
    );
    expect(configureIdx).toBeGreaterThan(hydrateIifeEnd);
  });

  it('attachRfSession drops delayed node hydrate after reconnect generation bump (#895)', () => {
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    expect(attachBody).toMatch(
      /loadMeshtasticNodeMapFromDb\(\)[\s\S]*?reconnectGenerationRef\.current !== generation[\s\S]*?applyMeshtasticNodesToUi/,
    );
  });

  it('uses nodeStore as the merge base and synchronizes runtime patches immediately', () => {
    const updateNodesBody = extractUseCallbackBody(SOURCE, 'updateNodes');
    expect(updateNodesBody).toContain('getIdentityNodeMap(identityId)');
    expect(updateNodesBody).toContain('syncNodesMapToIdentityStore(identityId, next)');
    expect(SOURCE).not.toMatch(
      /useEffect\(\(\) => \{[\s\S]{0,250}syncNodesMapToIdentityStore\(storeId, nodes\)/,
    );
  });

  it('commits identity-bound MQTT onNodeUpdate as one record without a deferred snapshot queue', () => {
    const start = SOURCE.indexOf('window.electronAPI.mqtt.onNodeUpdate(');
    expect(start).toBeGreaterThan(-1);
    const body = SOURCE.slice(start, SOURCE.indexOf('window.electronAPI.mqtt.onMessage(', start));
    expect(body).toContain('getIdentityNode(mqttIdentityId, nodeUpdate.node_id)');
    // Behavior (pending RF snapshot cannot revert the commit) is covered in coalescedNodeWrites.test.ts.
    expect(body).toContain('commitNodeRecordNow(mqttIdentityId, meshNodeToNodeRecord(node))');
    // A queued full-record snapshot can clobber later RF fields or resurrect deleted nodes.
    expect(body).not.toContain('enqueueNodeWrite(');
  });

  it('discards queued node writes before deleting the row in deleteNode', () => {
    // Behavior (queued and drained snapshots cannot recreate the node) is covered in
    // coalescedNodeWrites.test.ts; this pins the ordering in the runtime.
    const body = extractUseCallbackBody(SOURCE, 'deleteNode');
    const discardIdx = body.indexOf('discardNodeWrites(storeId, nodeId)');
    expect(discardIdx).toBeGreaterThan(-1);
    expect(discardIdx).toBeLessThan(body.indexOf('window.electronAPI.db.deleteNode(nodeId)'));
  });

  it('refreshNodesFromDb guards identity and reconnect generation before applying', () => {
    const refreshBody = extractUseCallbackBody(SOURCE, 'refreshNodesFromDb');
    expect(refreshBody).toContain('storeIdAtStart');
    expect(refreshBody).toContain('generationAtStart');
    expect(refreshBody).toContain('sameIdentityRefreshSession');
    expect(refreshBody).toContain('replaceNodesMapInIdentityStore');
    const loadIdx = refreshBody.indexOf('loadMeshtasticNodeMapFromDb');
    const guardIdx = refreshBody.indexOf('sameIdentityRefreshSession');
    expect(loadIdx).toBeGreaterThanOrEqual(0);
    expect(guardIdx).toBeGreaterThan(loadIdx);
  });
});

describe('useMeshtasticRuntime manual disconnect must not auto-reconnect', () => {
  it('finalizeDriverDisconnect clears reconnect session before driver teardown', () => {
    const finalizeBody = extractUseCallbackBody(SOURCE, 'finalizeDriverDisconnect');
    expect(finalizeBody.length).toBeGreaterThan(0);
    expect(finalizeBody).toContain('meshtasticExplicitDisconnectRef.current = true');
    expect(finalizeBody).toContain('connectionParamsRef.current = null');
    expect(finalizeBody).toContain('isReconnectingRef.current = false');
    expect(finalizeBody).toContain('reconnectConnectInFlightRef.current = false');
    expect(finalizeBody).toContain('reconnectAttemptRef.current = 0');
    expect(finalizeBody).toContain('reconnectGenerationRef.current++');
    expect(finalizeBody).toContain('meshtasticRfReconnectRef.current.cancel()');
    const driverIndex = finalizeBody.indexOf('connectionDriver.disconnect');
    const explicitIndex = finalizeBody.indexOf('meshtasticExplicitDisconnectRef.current = true');
    const cleanupIdx = finalizeBody.lastIndexOf('cleanupSubscriptions()');
    expect(explicitIndex).toBeGreaterThanOrEqual(0);
    if (driverIndex >= 0) {
      expect(driverIndex).toBeGreaterThan(explicitIndex);
      expect(cleanupIdx).toBeGreaterThan(driverIndex);
    }
  });

  it('attemptReconnect returns when connection params are cleared', () => {
    expect(ATTEMPT_RUNNER).toContain('onMissingParams?.()');
    expect(ATTEMPT_RUNNER).toMatch(/if \(!params\) \{[\s\S]*?isReconnecting\.set\(false\)/);
    const reconnectBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(reconnectBody).toContain('onMissingParams:');
    expect(reconnectBody).toContain('isReconnecting:');
  });

  it('Noble BLE disconnect handler respects explicit user disconnect before rehydrate', () => {
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?meshtasticExplicitDisconnectRef\.current[\s\S]*?skip reconnect \(user disconnect\)/,
    );
  });

  it('onPowerResume skips reconnect after explicit user disconnect', () => {
    assertPowerResumeSkipsOnExplicitDisconnect(SOURCE, 'meshtasticExplicitDisconnectRef.current');
  });
});

describe('useMeshtasticRuntime Linux BLE reconnect peripheral id backfill', () => {
  it('attachRfSession backfills blePeripheralId after a gesture-based Linux connect', () => {
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    expect(attachBody.length).toBeGreaterThan(0);
    // Guarded by `!connectionParamsRef.current.blePeripheralId` so an already-known
    // peripheralId (picker flow, Noble) is never clobbered.
    expect(attachBody).toMatch(
      /type === 'ble' &&\s*reconnectGenerationRef\.current === generation &&\s*connectionParamsRef\.current &&\s*!connectionParamsRef\.current\.blePeripheralId/,
    );
    expect(attachBody).toContain('getBlePeripheralIdFromMeshTransport(activeDevice.transport)');
    expect(attachBody).toContain(
      'connectionParamsRef.current.blePeripheralId = resolvedPeripheralId',
    );
  });

  it('gates the backfill on the generation captured at attachRfSession start (no cross-session stamping)', () => {
    // A superseded attachRfSession (newer prepareRfConnect already bumped
    // reconnectGenerationRef and replaced connectionParamsRef.current) must not write
    // its resolved device id onto a different, newer session's connectionParamsRef.
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    const generationCaptureIdx = attachBody.indexOf(
      'const generation = attemptGeneration ?? reconnectGenerationRef.current',
    );
    const guardIdx = attachBody.indexOf('reconnectGenerationRef.current === generation');
    const backfillIdx = attachBody.indexOf(
      'connectionParamsRef.current.blePeripheralId = resolvedPeripheralId',
    );
    expect(generationCaptureIdx).toBeGreaterThanOrEqual(0);
    expect(guardIdx).toBeGreaterThan(generationCaptureIdx);
    expect(backfillIdx).toBeGreaterThan(guardIdx);
  });

  it('re-pushes MQTT channel keys when resolvedChannelConfigs change (RF after cold-start MQTT)', () => {
    // PacketRouter → deviceStore channel configs must re-sync topic→index after MQTT
    // connects with empty/MQTT-only maps (Colorado public LongFast on non-0 slot).
    // Debounced while RF channels stream; main updateChannelKeys is merge-safe.
    expect(SOURCE).toMatch(
      /channelConfigsRef\.current = resolvedChannelConfigs;\s*schedulePushMqttChannelKeys\(\);/,
    );
    expect(SOURCE).toMatch(/\[resolvedChannelConfigs, schedulePushMqttChannelKeys\]/);
    expect(SOURCE).toMatch(/createDebouncedMqttChannelKeysPush/);
    expect(SOURCE).toMatch(/MESHTASTIC_MQTT_CHANNEL_KEYS_DEBOUNCE_MS/);
    expect(SOURCE).toMatch(/radioSessionId/);
    expect(SOURCE).toMatch(/meshtasticMqttChannelKeyEntries\(channelConfigsRef\.current\)/);
    expect(SOURCE).toMatch(/updateChannelKeys\(\{/);
    // Hook-state channelConfigs alone must not be the only push trigger (stays empty on RF path).
    expect(SOURCE).not.toMatch(
      /pushMqttChannelKeys\(\);\s*\}, \[channelConfigs, mqttStatus, pushMqttChannelKeys\]/,
    );
  });

  it('resolves channels via the pure resolveMeshtasticChannels selector, caching post-commit only', () => {
    // meshtasticIdentityId is nulled on every disconnect (cleanupSubscriptions) and only
    // restored once wire subscriptions rebind, briefly making the resolved channel list
    // fall through to the single-channel `channels` placeholder default — which used to
    // clobber ChatPanel's channel selection on every reconnect. resolveMeshtasticChannels
    // (behavior covered directly in resolveMeshtasticChannels.test.ts, no mocking needed)
    // bridges that gap via a cache; the cache write must stay out of the useMemo that
    // calls it (React may replay/discard a render, leaking uncommitted channels) and live
    // in an effect instead.
    expect(SOURCE).toContain('resolveMeshtasticChannels(');
    expect(SOURCE).toContain('lastKnownChannelsRef');
    const resolvedChannelsIdx = SOURCE.indexOf('const resolvedChannels = useMemo(');
    expect(resolvedChannelsIdx).toBeGreaterThan(-1);
    const resolvedChannelsBody = SOURCE.slice(resolvedChannelsIdx, resolvedChannelsIdx + 900);
    expect(resolvedChannelsBody).not.toContain('lastKnownChannelsRef.current =');
    expect(resolvedChannelsBody).toContain('lastKnownChannels: lastKnownChannelsRef.current');
    expect(resolvedChannelsBody).toContain(
      'persistedLastChannels: persistedChannelLayout?.channels',
    );

    const cacheEffectIdx = SOURCE.indexOf(
      'useEffect(() => {\n    if (!meshtasticIdentityId) return;\n    if (\n      lastKnownChannelsIdentityRef.current != null &&\n      lastKnownChannelsIdentityRef.current !== meshtasticIdentityId\n    ) {\n      lastKnownChannelsRef.current = [];',
    );
    expect(cacheEffectIdx).toBeGreaterThan(resolvedChannelsIdx);
  });

  it('keeps the carried-forward channel list across disconnect; clears on a different radio identity or profile rebind', () => {
    // Unread channel chips must stay openable while disconnected. cleanupSubscriptions
    // must not wipe lastKnownChannels (including on explicit disconnect), and a null
    // identity gap keeps the cache. A different non-null identity drops the previous
    // radio's cache so another radio cannot inherit its channels after disconnecting.
    const cleanupIdx = SOURCE.indexOf('const cleanupSubscriptions = useCallback(');
    expect(cleanupIdx).toBeGreaterThan(-1);
    const cleanupBody = SOURCE.slice(cleanupIdx, cleanupIdx + 1200);
    expect(cleanupBody).not.toContain('lastKnownChannelsRef.current = []');

    expect(SOURCE).toContain('lastKnownChannelsIdentityRef.current !== meshtasticIdentityId');
    expect(SOURCE).toContain('if (!meshtasticIdentityId) return;');

    const handlerIdx = SOURCE.indexOf('const onHistoryIdentity = (ev: Event) => {');
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerWindow = SOURCE.slice(handlerIdx, handlerIdx + 900);
    expect(handlerWindow).toContain('lastKnownChannelsRef.current = []');
    expect(handlerWindow).toContain("setChannels([{ index: 0, name: 'Primary' }])");
    expect(handlerWindow).toContain('setChannelConfigs([])');
    expect(handlerWindow).toContain('MESH_PROFILE_HISTORY_IDENTITY_EVENT');
  });

  it('persists a completed Meshtastic layout, including a real Primary-only dump', () => {
    expect(SOURCE).toContain("saveLastChannelLayout('meshtastic'");
    expect(SOURCE).toContain("state.status === 'configured' || state.status === 'stale'");
    expect(SOURCE).toContain('shouldPersistMeshtasticLastChannelLayout');
    expect(SOURCE).not.toContain(
      "pills.length === 1 && pills[0]?.index === 0 && pills[0]?.name === 'Primary'",
    );
  });

  it('clears MQTT-only hook channels when RF attaches, not while open is pending', () => {
    expect(SOURCE).toContain('isMeshtasticMqttOnlyChannelDump');
    const prepareBody = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(prepareBody).not.toContain('setChannelConfigs([])');
    const attachBody = extractUseCallbackBody(SOURCE, 'attachRfSession');
    expect(attachBody).toContain('setChannelConfigs([])');
    expect(attachBody).toContain('channelConfigsRef.current = []');
  });

  it('rebuilds MQTT-only configs when RF connect fails or the link drops', () => {
    const failureBlock = extractUseCallbackBody(SOURCE, 'handleRfConnectFailure');
    const lostBlock = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    expect(failureBlock).toContain('restoreMqttOnlyChannelConfigs()');
    expect(lostBlock).toContain('restoreMqttOnlyChannelConfigs()');
    expect(SOURCE).toContain("mqttStatusRef.current !== 'connected'");
  });

  it('includes historical own-node IDs from ownNodeNumsForPublicKey in the MQTT third-party DM filter', () => {
    const dmFilterIdx = SOURCE.indexOf('isMeshtasticMqttThirdPartyDm(');
    expect(dmFilterIdx).toBeGreaterThan(-1);
    const dmFilterWindow = SOURCE.slice(Math.max(0, dmFilterIdx - 300), dmFilterIdx + 400);
    expect(dmFilterWindow).toContain('getIdentityNode(');
    expect(dmFilterWindow).toContain('ownNodeNumsForPublicKey(getOwnNodeHistorySnapshot()');
  });

  it('reads live deviceStore moduleConfigs for both MQTT proxy suppression and proxy bridge', () => {
    expect(SOURCE).toContain('function readLiveMeshtasticModuleConfigs(');
    const helperIdx = SOURCE.indexOf('function readLiveMeshtasticModuleConfigs(');
    const helperBody = SOURCE.slice(helperIdx, helperIdx + 400);
    expect(helperBody).toContain('useDeviceStore.getState().devices[identityId]?.moduleConfigs');
    expect(SOURCE).toMatch(
      /isProxyActive:\s*\(\)\s*=>\s*isMeshtasticMqttProxyActive\(\s*readLiveMeshtasticModuleConfigs\(/,
    );
    expect(SOURCE).toMatch(
      /isMqttProxyActive:\s*\(\)\s*=>\s*isMeshtasticMqttProxyActive\(\s*readLiveMeshtasticModuleConfigs\(/,
    );
  });
});

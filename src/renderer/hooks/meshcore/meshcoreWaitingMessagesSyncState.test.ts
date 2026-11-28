import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHCORE_WAITING_MESSAGES_SILENT_FOLLOW_UP_CHAIN_MAX } from '../../lib/timeConstants';
import {
  clearMeshcoreWaitingMessagesFollowUp,
  getMeshcoreProcessWaitingMessagesInFlight,
  getMeshcoreWaitingMessagesSilentFollowUpChainCount,
  requestMeshcoreWaitingMessagesFollowUp,
  requestMeshcoreWaitingMessagesForceFollowUp,
  requestMeshcoreWaitingMessagesManualFollowUp,
  resetMeshcoreProcessWaitingMessagesSync,
  resetMeshcoreWaitingMessagesSilentFollowUpChain,
  setMeshcoreProcessWaitingMessagesInFlight,
  takeMeshcoreWaitingMessagesFollowUp,
  takeMeshcoreWaitingMessagesForceFollowUp,
  takeMeshcoreWaitingMessagesManualFollowUp,
} from './meshcoreWaitingMessagesSyncState';

describe('meshcoreWaitingMessagesSyncState follow-up chaining', () => {
  beforeEach(() => {
    setMeshcoreProcessWaitingMessagesInFlight(null);
    clearMeshcoreWaitingMessagesFollowUp();
    resetMeshcoreWaitingMessagesSilentFollowUpChain();
  });

  it('force follow-up survives in-flight coalesce and is taken once', () => {
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toBeNull();
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesForceFollowUp(true);
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toEqual({ incrementalOnly: true });
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toBeNull();
  });

  it('force follow-up is cleared by clearMeshcoreWaitingMessagesFollowUp', () => {
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesForceFollowUp(true);
    clearMeshcoreWaitingMessagesFollowUp();
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toBeNull();
  });

  it('requests follow-up only while a drain is in flight', () => {
    requestMeshcoreWaitingMessagesFollowUp();
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(false);

    const inFlight = Promise.resolve('ok' as const);
    setMeshcoreProcessWaitingMessagesInFlight(inFlight);
    requestMeshcoreWaitingMessagesFollowUp();
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(true);
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(false);
  });

  it('requests manual follow-up only while a drain is in flight', () => {
    requestMeshcoreWaitingMessagesManualFollowUp();
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(false);

    const inFlight = Promise.resolve('ok' as const);
    setMeshcoreProcessWaitingMessagesInFlight(inFlight);
    requestMeshcoreWaitingMessagesManualFollowUp();
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(true);
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(false);
  });

  it('manual follow-up takes priority over silent follow-up', () => {
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesFollowUp();
    requestMeshcoreWaitingMessagesManualFollowUp();
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(true);
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(true);
  });

  it('clearMeshcoreWaitingMessagesFollowUp resets both silent and manual follow-up flags', () => {
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesFollowUp();
    requestMeshcoreWaitingMessagesManualFollowUp();
    clearMeshcoreWaitingMessagesFollowUp();
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(false);
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(false);
  });

  it('caps silent follow-up chain depth without blocking manual follow-up', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    for (let i = 0; i < MESHCORE_WAITING_MESSAGES_SILENT_FOLLOW_UP_CHAIN_MAX; i += 1) {
      requestMeshcoreWaitingMessagesFollowUp();
      expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(true);
    }
    expect(getMeshcoreWaitingMessagesSilentFollowUpChainCount()).toBe(
      MESHCORE_WAITING_MESSAGES_SILENT_FOLLOW_UP_CHAIN_MAX,
    );
    requestMeshcoreWaitingMessagesFollowUp();
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('silent follow-up chain capped'));

    requestMeshcoreWaitingMessagesManualFollowUp();
    expect(takeMeshcoreWaitingMessagesManualFollowUp()).toBe(true);
    warnSpy.mockRestore();
  });

  it('clears follow-up and silent drain UI on reset', () => {
    const setWaitingMessagesCount = vi.fn();
    const setWaitingMessagesSyncActive = vi.fn();
    const setWaitingMessagesSyncProgress = vi.fn();
    const setWaitingMessagesSilentDrainActive = vi.fn();
    const setWaitingMessagesDrainDeferred = vi.fn();

    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesFollowUp();
    requestMeshcoreWaitingMessagesForceFollowUp(true);

    resetMeshcoreProcessWaitingMessagesSync(
      setWaitingMessagesCount,
      setWaitingMessagesSyncActive,
      setWaitingMessagesSyncProgress,
      setWaitingMessagesSilentDrainActive,
      setWaitingMessagesDrainDeferred,
    );

    expect(getMeshcoreProcessWaitingMessagesInFlight()).toBeNull();
    expect(takeMeshcoreWaitingMessagesFollowUp()).toBe(false);
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toBeNull();
    expect(getMeshcoreWaitingMessagesSilentFollowUpChainCount()).toBe(0);
    expect(setWaitingMessagesSilentDrainActive).toHaveBeenCalledWith(false);
    expect(setWaitingMessagesDrainDeferred).toHaveBeenCalledWith(false);

    // After reset, a new force follow-up must not inherit incrementalOnly from before reset.
    setMeshcoreProcessWaitingMessagesInFlight(Promise.resolve('ok'));
    requestMeshcoreWaitingMessagesForceFollowUp(false);
    expect(takeMeshcoreWaitingMessagesForceFollowUp()).toEqual({ incrementalOnly: false });
  });
});

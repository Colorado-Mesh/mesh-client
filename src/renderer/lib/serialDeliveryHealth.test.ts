import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pushAppToast } from '../components/Toast';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import {
  clearSerialPostWakeUntrusted,
  isSerialPostWakeUntrusted,
  noteSerialDeliveryFailure,
  noteSerialPostWakeUntrusted,
  noteSerialTransportLoss,
  resetSerialDeliveryHealthForTests,
} from './serialDeliveryHealth';
import { mockConsoleWarn } from './vitestConsoleMock';

vi.mock('../components/Toast', () => ({
  pushAppToast: vi.fn(),
}));

vi.mock('./i18n', () => ({
  default: { t: (key: string) => key },
}));

describe('serialDeliveryHealth', () => {
  beforeEach(() => {
    resetSerialDeliveryHealthForTests();
    useConnectionStore.setState({ connections: {} });
    vi.mocked(pushAppToast).mockClear();
  });

  afterEach(() => {
    resetSerialDeliveryHealthForTests();
  });

  it('tags transport-loss with protocol when provided', () => {
    const { spy: warnSpy, restore } = mockConsoleWarn();
    try {
      noteSerialTransportLoss({ connectionType: 'serial', protocol: 'meshtastic' });
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1131 [serialDeliveryHealth] transport-loss protocol=meshtastic',
      );
    } finally {
      restore();
    }
  });

  it('ignores delivery failures when connection is not serial', () => {
    setConnection('id-ble', {
      status: 'configured',
      connectionType: 'ble',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 1,
    });
    noteSerialTransportLoss({ connectionType: 'ble' });
    noteSerialDeliveryFailure({ reason: 'delivery-ack-timeout', connectionType: 'ble' });
    noteSerialDeliveryFailure({ reason: 'delivery-ack-timeout', connectionType: 'ble' });
    expect(pushAppToast).not.toHaveBeenCalled();
  });

  it('nudges after transport loss plus repeated delivery ACK timeouts on serial', async () => {
    setConnection('id-serial', {
      status: 'configured',
      connectionType: 'serial',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 1,
    });
    noteSerialTransportLoss({ connectionType: 'serial' });
    noteSerialDeliveryFailure({ reason: 'delivery-ack-timeout', connectionType: 'serial' });
    expect(pushAppToast).not.toHaveBeenCalled();
    noteSerialDeliveryFailure({ reason: 'delivery-ack-timeout', connectionType: 'serial' });
    await vi.waitFor(() => {
      expect(pushAppToast).toHaveBeenCalledWith(
        'connectionBanner.serialDeliveryUnhealthy',
        'warning',
        8000,
      );
    });
    const serialConn = useConnectionStore.getState().connections['id-serial'];
    expect(serialConn).toBeDefined();
    expect(serialConn.serialNeedsReselect).toBe(true);
  });

  it('nudges immediately on probe-failed for serial', async () => {
    setConnection('id-serial', {
      status: 'configured',
      connectionType: 'serial',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 1,
    });
    noteSerialDeliveryFailure({ reason: 'probe-failed', connectionType: 'serial' });
    await vi.waitFor(() => {
      expect(pushAppToast).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps post-wake untrusted until cleared by probe (not wall-clock alone)', () => {
    noteSerialPostWakeUntrusted(1);
    expect(isSerialPostWakeUntrusted()).toBe(true);
    clearSerialPostWakeUntrusted();
    expect(isSerialPostWakeUntrusted()).toBe(false);
  });

  it('keeps delivery-failure counters scoped per serial identity', async () => {
    vi.useFakeTimers();
    try {
      setConnection('serial-a', {
        status: 'configured',
        connectionType: 'serial',
        mqttStatus: 'disconnected',
        reconnectAttempt: 0,
        myNodeNum: 1,
      });
      setConnection('serial-b', {
        status: 'configured',
        connectionType: 'serial',
        mqttStatus: 'disconnected',
        reconnectAttempt: 0,
        myNodeNum: 2,
      });
      noteSerialTransportLoss({ connectionType: 'serial', identityId: 'serial-a' });
      noteSerialDeliveryFailure({
        reason: 'delivery-ack-timeout',
        connectionType: 'serial',
        identityId: 'serial-a',
      });
      noteSerialDeliveryFailure({
        reason: 'delivery-ack-timeout',
        connectionType: 'serial',
        identityId: 'serial-b',
      });
      expect(pushAppToast).not.toHaveBeenCalled();
      noteSerialDeliveryFailure({
        reason: 'delivery-ack-timeout',
        connectionType: 'serial',
        identityId: 'serial-a',
      });
      await vi.waitFor(() => {
        expect(pushAppToast).toHaveBeenCalledTimes(1);
      });
      const connB = useConnectionStore.getState().connections['serial-b'];
      expect(connB.serialNeedsReselect).toBeFalsy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts global transport-loss toward an identity serial delivery timeout', async () => {
    setConnection('id-serial', {
      status: 'configured',
      connectionType: 'serial',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 1,
    });
    noteSerialTransportLoss({ connectionType: 'serial' });
    noteSerialDeliveryFailure({
      reason: 'delivery-ack-timeout',
      connectionType: 'serial',
      identityId: 'id-serial',
    });
    expect(pushAppToast).not.toHaveBeenCalled();
    noteSerialDeliveryFailure({
      reason: 'delivery-ack-timeout',
      connectionType: 'serial',
      identityId: 'id-serial',
    });
    await vi.waitFor(() => {
      expect(pushAppToast).toHaveBeenCalledTimes(1);
    });
    const serialConn = useConnectionStore.getState().connections['id-serial'];
    expect(serialConn.serialNeedsReselect).toBe(true);
  });

  it('does not attribute BLE timeouts to an unrelated serial connection', () => {
    setConnection('id-serial', {
      status: 'configured',
      connectionType: 'serial',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 1,
    });
    setConnection('id-ble', {
      status: 'configured',
      connectionType: 'ble',
      mqttStatus: 'disconnected',
      reconnectAttempt: 0,
      myNodeNum: 2,
    });
    noteSerialTransportLoss({ connectionType: 'serial', identityId: 'id-serial' });
    noteSerialDeliveryFailure({
      reason: 'delivery-ack-timeout',
      connectionType: 'ble',
      identityId: 'id-ble',
    });
    noteSerialDeliveryFailure({
      reason: 'delivery-ack-timeout',
      connectionType: 'ble',
      identityId: 'id-ble',
    });
    expect(pushAppToast).not.toHaveBeenCalled();
    const serialConn = useConnectionStore.getState().connections['id-serial'];
    expect(serialConn).toBeDefined();
    expect(serialConn.serialNeedsReselect).toBeFalsy();
  });
});

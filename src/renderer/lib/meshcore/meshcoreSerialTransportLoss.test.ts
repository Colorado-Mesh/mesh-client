import type { Connection } from '@liamcottle/meshcore.js';
import { describe, expect, it, vi } from 'vitest';

import { meshcoreUsbConnection, UsbRadio } from '../usbRadioTestHelpers';
import {
  attachMeshcoreSerialTransportLossWatch,
  getSerialPortFromMeshcoreConnection,
  isWebSerialTransportLostError,
} from './meshcoreSerialTransportLoss';

type MeshcoreWritableConn = Connection & { writable: WritableStream<Uint8Array> };

function makeMockPort() {
  const handlers = new Map<string, EventListener>();
  const port = {
    addEventListener: vi.fn((type: string, handler: EventListener) => {
      handlers.set(type, handler);
    }),
    removeEventListener: vi.fn((type: string) => {
      handlers.delete(type);
    }),
    close: vi.fn(),
  } as unknown as SerialPort;
  return { port, handlers };
}

describe('meshcoreSerialTransportLoss', () => {
  it('isWebSerialTransportLostError is the same heuristic used by the Meshtastic detector', () => {
    const err = new DOMException('Failed to write: The device has been lost.', 'NetworkError');
    expect(isWebSerialTransportLostError(err)).toBe(true);
    expect(isWebSerialTransportLostError(new Error('Packet does not exist'))).toBe(false);
  });

  describe('getSerialPortFromMeshcoreConnection', () => {
    it('finds the port of a USB connection of meshcore.js', async () => {
      const radio = new UsbRadio('radio', 1);
      await radio.open();
      const conn = meshcoreUsbConnection(radio);

      expect(getSerialPortFromMeshcoreConnection(conn)).toBe(radio);
      await conn.close();
    });

    it('returns null for a connection without a serial port', () => {
      expect(getSerialPortFromMeshcoreConnection({})).toBeNull();
      expect(getSerialPortFromMeshcoreConnection(null)).toBeNull();
      expect(getSerialPortFromMeshcoreConnection(undefined)).toBeNull();
    });
  });

  describe('attachMeshcoreSerialTransportLossWatch', () => {
    it('notifies once on a serial disconnect event', () => {
      const onLost = vi.fn();
      const { port, handlers } = makeMockPort();
      const inner = new WritableStream<Uint8Array>({ write: vi.fn() });
      const conn = { serialPort: port, writable: inner } as unknown as MeshcoreWritableConn;

      attachMeshcoreSerialTransportLossWatch(conn, onLost);
      handlers.get('disconnect')?.(new Event('disconnect'));
      handlers.get('disconnect')?.(new Event('disconnect'));

      expect(onLost).toHaveBeenCalledTimes(1);
    });

    it('notifies once on a wrapped write failure', async () => {
      const onLost = vi.fn();
      const inner = new WritableStream<Uint8Array>({
        write() {
          throw new DOMException('The device has been lost.', 'NetworkError');
        },
      });
      const conn = { writable: inner } as unknown as MeshcoreWritableConn;

      attachMeshcoreSerialTransportLossWatch(conn, onLost);

      const writer = conn.writable.getWriter();
      await expect(writer.write(new Uint8Array([1]))).rejects.toBeInstanceOf(DOMException);
      expect(onLost).toHaveBeenCalledTimes(1);
    });

    it('does not double-notify when both disconnect and write failure fire', async () => {
      const onLost = vi.fn();
      const { port, handlers } = makeMockPort();
      const inner = new WritableStream<Uint8Array>({
        write() {
          throw new DOMException('The device has been lost.', 'NetworkError');
        },
      });
      const conn = { serialPort: port, writable: inner } as unknown as MeshcoreWritableConn;

      attachMeshcoreSerialTransportLossWatch(conn, onLost);
      handlers.get('disconnect')?.(new Event('disconnect'));
      const writer = conn.writable.getWriter();
      await expect(writer.write(new Uint8Array([1]))).rejects.toBeInstanceOf(DOMException);

      expect(onLost).toHaveBeenCalledTimes(1);
    });

    it('wraps `writable` so concurrent getWriter() calls do not throw WritableStream is locked', async () => {
      let innerWriteCount = 0;
      const inner = new WritableStream<Uint8Array>({
        async write() {
          innerWriteCount++;
          await new Promise((resolve) => setTimeout(resolve, 10));
        },
      });
      const conn = { writable: inner } as unknown as MeshcoreWritableConn;

      attachMeshcoreSerialTransportLossWatch(conn, vi.fn());

      const w1 = conn.writable.getWriter();
      const w2 = conn.writable.getWriter();
      await Promise.all([w1.write(new Uint8Array([1])), w2.write(new Uint8Array([2]))]);
      w1.releaseLock();
      w2.releaseLock();

      expect(innerWriteCount).toBe(2);
    });

    it('removes the disconnect listener on cleanup', () => {
      const { port, handlers } = makeMockPort();
      const inner = new WritableStream<Uint8Array>({ write: vi.fn() });
      const conn = { serialPort: port, writable: inner } as unknown as MeshcoreWritableConn;

      const detach = attachMeshcoreSerialTransportLossWatch(conn, vi.fn());
      detach();

      expect(port.removeEventListener).toHaveBeenCalledWith('disconnect', expect.any(Function));
      expect(handlers.size).toBe(0);
    });

    it('can still abort a write that hangs after cleanup', async () => {
      const signals: AbortSignal[] = [];
      const inner = new WritableStream<Uint8Array>({
        write: (_chunk, controller) => {
          signals.push(controller.signal);
          return new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => {
              reject(new DOMException('The write was aborted.', 'AbortError'));
            });
          });
        },
      });
      const conn = { writable: inner } as unknown as MeshcoreWritableConn;
      const onLost = vi.fn();
      const detach = attachMeshcoreSerialTransportLossWatch(conn, onLost);
      const write = conn.writable.getWriter().write(new Uint8Array([1]));
      const failed = expect(write).rejects.toThrow('The write was aborted.');
      await vi.waitFor(() => {
        expect(signals).toHaveLength(1);
      });

      detach();
      await conn.writable.abort();

      await failed;
      expect(signals[0].aborted).toBe(true);
      expect(inner.locked).toBe(false);
      expect(onLost).not.toHaveBeenCalled();
    });

    it('does not give a closed connection the stream of the next one on that port', async () => {
      const radio = new UsbRadio('radio', 1);
      await radio.open();
      const older = meshcoreUsbConnection(radio) as unknown as MeshcoreWritableConn;
      const detach = attachMeshcoreSerialTransportLossWatch(older, vi.fn());
      await older.close();
      await radio.open();
      const newer = meshcoreUsbConnection(radio) as unknown as MeshcoreWritableConn;

      detach();
      await older.writable.abort().catch(() => {});

      const writer = newer.writable.getWriter();
      await expect(writer.write(new Uint8Array([1]))).resolves.toBeUndefined();
      writer.releaseLock();
      await newer.close();
    });

    it('is a no-op cleanup when there is no port and no writable stream', () => {
      const conn = {} as unknown as MeshcoreWritableConn;
      const detach = attachMeshcoreSerialTransportLossWatch(conn, vi.fn());
      expect(() => {
        detach();
      }).not.toThrow();
    });

    it('does not notify after detach when a late write failure arrives', async () => {
      const onLost = vi.fn();
      const inner = new WritableStream<Uint8Array>({
        write() {
          throw new TypeError('Cannot write to a CLOSED writable stream');
        },
      });
      const conn = { writable: inner } as unknown as MeshcoreWritableConn;

      const detach = attachMeshcoreSerialTransportLossWatch(conn, onLost);
      const writer = conn.writable.getWriter();
      detach();
      await expect(writer.write(new Uint8Array([1]))).rejects.toBeInstanceOf(TypeError);
      expect(onLost).not.toHaveBeenCalled();
    });

    it('does not notify after detach when a late disconnect handler runs', () => {
      const onLost = vi.fn();
      const { port, handlers } = makeMockPort();
      const inner = new WritableStream<Uint8Array>({ write: vi.fn() });
      const conn = { serialPort: port, writable: inner } as unknown as MeshcoreWritableConn;

      const detach = attachMeshcoreSerialTransportLossWatch(conn, onLost);
      const disconnectHandler = handlers.get('disconnect');
      expect(disconnectHandler).toBeTypeOf('function');
      detach();
      // active=false before removeEventListener — a racing disconnect must not recover.
      disconnectHandler?.(new Event('disconnect'));
      expect(onLost).not.toHaveBeenCalled();
    });
  });
});

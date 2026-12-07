/**
 * nRF52 DFU serial transport — port of liamcottle/rnode-flasher nrf52_dfu_flasher.js
 * (adafruit-nrfutil dfu_transport_serial.py)
 */
import { strFromU8, unzipSync } from 'fflate';

import { closeSerialPortIfOpen } from '@/renderer/lib/connection';

import { blobToUint8Array, sleepMillis } from './binaryUtils';
import type { FlashProgressCallback } from './types';

/** Abort DFU when no packet progress (USB drop mid-transfer). */
export const NRF52_DFU_STALL_TIMEOUT_MS = 60_000;

/** CRC16-CCITT (init 0xffff) used by the Adafruit/Nordic legacy serial DFU init packet. */
export function nrf52DfuCrc16(binaryData: Uint8Array, crc = 0xffff): number {
  for (const b of binaryData) {
    crc = ((crc >> 8) & 0x00ff) | ((crc << 8) & 0xff00);
    crc ^= b;
    crc ^= (crc & 0x00ff) >> 4;
    crc ^= (crc << 8) << 4;
    crc ^= ((crc & 0x00ff) << 4) << 1;
  }
  return crc & 0xffff;
}

export interface Nrf52FlashOptions {
  /** Cancellation closes the serial port; rejects with `NRF52_DFU_CANCELLED`. */
  signal?: AbortSignal;
}

/** Own-property Uint8Array lookup so inherited names like `__proto__` cannot pass. */
function zipEntryBytes(zipFiles: Record<string, Uint8Array>, name: string): Uint8Array | undefined {
  if (!Object.prototype.hasOwnProperty.call(zipFiles, name)) return undefined;
  const value = zipFiles[name];
  return value instanceof Uint8Array ? value : undefined;
}

export class Nrf52DfuFlasher {
  static readonly DFU_TOUCH_BAUD = 1200;
  static readonly SERIAL_PORT_OPEN_WAIT_TIME = 0.1;
  static readonly TOUCH_RESET_WAIT_TIME = 1.5;
  static readonly FLASH_BAUD = 115200;
  static readonly HEX_TYPE_APPLICATION = 4;
  static readonly DFU_INIT_PACKET = 1;
  static readonly DFU_START_PACKET = 3;
  static readonly DFU_DATA_PACKET = 4;
  static readonly DFU_STOP_DATA_PACKET = 5;
  static readonly DATA_INTEGRITY_CHECK_PRESENT = 1;
  static readonly RELIABLE_PACKET = 1;
  static readonly HCI_PACKET_TYPE = 14;
  static readonly FLASH_PAGE_SIZE = 4096;
  static readonly FLASH_PAGE_ERASE_TIME = 0.0897;
  static readonly FLASH_WORD_WRITE_TIME = 0.0001;
  static readonly DFU_PACKET_MAX_SIZE = 512;

  private sequenceNumber = 0;
  private sd_size = 0;
  private total_size = 0;
  private signal: AbortSignal | undefined;

  constructor(private readonly serialPort: SerialPort) {}

  async sendPacket(data: number[] | Uint8Array): Promise<void> {
    const writer = this.serialPort.writable!.getWriter();
    try {
      await writer.write(new Uint8Array(data));
    } finally {
      writer.releaseLock();
    }
  }

  async enterDfuMode(): Promise<void> {
    await this.serialPort.open({ baudRate: Nrf52DfuFlasher.DFU_TOUCH_BAUD });
    await sleepMillis(Nrf52DfuFlasher.SERIAL_PORT_OPEN_WAIT_TIME * 1000);
    await this.serialPort.close();
    await sleepMillis(Nrf52DfuFlasher.TOUCH_RESET_WAIT_TIME * 1000);
  }

  async flash(
    firmwareZipBlob: Blob,
    progressCallback?: FlashProgressCallback,
    options: Nrf52FlashOptions = {},
  ): Promise<void> {
    this.signal = options.signal;
    if (this.signal?.aborted) {
      throw new Error('NRF52_DFU_CANCELLED');
    }
    const bytes = await blobToUint8Array(firmwareZipBlob);
    // Inflate the manifest alone first so an unrelated compressed bomb in the archive is never
    // expanded on the renderer thread (validateNrf52DfuPackage already checked the three files).
    const manifestZip = unzipSync(bytes, {
      filter: (file) => file.name === 'manifest.json',
    });
    const manifestFile = zipEntryBytes(manifestZip, 'manifest.json');
    if (!manifestFile) {
      throw new Error('manifest.json not found in firmware file');
    }

    const json = JSON.parse(strFromU8(manifestFile)) as {
      manifest: { application?: { bin_file: string; dat_file: string } };
    };
    const manifest = json.manifest;

    if (manifest.application) {
      const { bin_file, dat_file } = manifest.application;
      const wanted = new Set([bin_file, dat_file]);
      const zipFiles = unzipSync(bytes, {
        filter: (file) => !file.name.endsWith('/') && wanted.has(file.name),
      });
      await this.dfuSendImage(
        Nrf52DfuFlasher.HEX_TYPE_APPLICATION,
        zipFiles,
        manifest.application,
        progressCallback,
      );
    }
  }

  private async dfuSendImage(
    programMode: number,
    zipFiles: Record<string, Uint8Array>,
    firmwareManifest: { bin_file: string; dat_file: string },
    progressCallback?: FlashProgressCallback,
  ): Promise<void> {
    await this.serialPort.open({ baudRate: Nrf52DfuFlasher.FLASH_BAUD });
    await sleepMillis(Nrf52DfuFlasher.SERIAL_PORT_OPEN_WAIT_TIME * 1000);

    const softdeviceSize = 0;
    const bootloaderSize = 0;

    const firmware = zipEntryBytes(zipFiles, firmwareManifest.bin_file);
    if (!firmware) {
      throw new Error(`${firmwareManifest.bin_file} not found in firmware zip`);
    }

    const initPacket = zipEntryBytes(zipFiles, firmwareManifest.dat_file);
    if (!initPacket) {
      throw new Error(`${firmwareManifest.dat_file} not found in firmware zip`);
    }

    if (programMode !== Nrf52DfuFlasher.HEX_TYPE_APPLICATION) {
      throw new Error('Only application flashing is supported');
    }

    const applicationSize = firmware.length;

    await this.sendStartDfu(programMode, softdeviceSize, bootloaderSize, applicationSize);
    await this.sendInitPacket(initPacket);
    await this.sendFirmware(firmware, progressCallback);
  }

  /** Exposed for unit tests. */
  calcCrc16(binaryData: Uint8Array, crc = 0xffff): number {
    return nrf52DfuCrc16(binaryData, crc);
  }

  /** Exposed for unit tests. */
  slipEncodeEscChars(dataIn: number[]): number[] {
    const result: number[] = [];
    for (const char of dataIn) {
      if (char === 0xc0) {
        result.push(0xdb, 0xdc);
      } else if (char === 0xdb) {
        result.push(0xdb, 0xdd);
      } else {
        result.push(char);
      }
    }
    return result;
  }

  createHciPacketFromFrame(frame: number[]): number[] {
    this.sequenceNumber = (this.sequenceNumber + 1) % 8;

    const slipHeaderBytes = this.createSlipHeader(
      this.sequenceNumber,
      Nrf52DfuFlasher.DATA_INTEGRITY_CHECK_PRESENT,
      Nrf52DfuFlasher.RELIABLE_PACKET,
      Nrf52DfuFlasher.HCI_PACKET_TYPE,
      frame.length,
    );

    const data = [...slipHeaderBytes, ...frame];
    const crc = this.calcCrc16(new Uint8Array(data), 0xffff);
    data.push(crc & 0xff, (crc & 0xff00) >> 8);

    return [0xc0, ...this.slipEncodeEscChars(data), 0xc0];
  }

  private getEraseWaitTime(): number {
    return Math.max(
      0.5,
      (this.total_size / Nrf52DfuFlasher.FLASH_PAGE_SIZE + 1) *
        Nrf52DfuFlasher.FLASH_PAGE_ERASE_TIME,
    );
  }

  private createImageSizePacket(softdeviceSize = 0, bootloaderSize = 0, appSize = 0): number[] {
    return [
      ...this.int32ToBytes(softdeviceSize),
      ...this.int32ToBytes(bootloaderSize),
      ...this.int32ToBytes(appSize),
    ];
  }

  private async sendStartDfu(
    mode: number,
    softdevice_size = 0,
    bootloader_size = 0,
    app_size = 0,
  ): Promise<void> {
    const frame = [
      ...this.int32ToBytes(Nrf52DfuFlasher.DFU_START_PACKET),
      ...this.int32ToBytes(mode),
      ...this.createImageSizePacket(softdevice_size, bootloader_size, app_size),
    ];

    await this.sendPacket(this.createHciPacketFromFrame(frame));

    this.sd_size = softdevice_size;
    this.total_size = softdevice_size + bootloader_size + app_size;

    await sleepMillis(this.getEraseWaitTime() * 1000);
  }

  private async sendInitPacket(initPacket: Uint8Array): Promise<void> {
    const frame = [
      ...this.int32ToBytes(Nrf52DfuFlasher.DFU_INIT_PACKET),
      ...initPacket,
      ...this.int16ToBytes(0x0000),
    ];
    await this.sendPacket(this.createHciPacketFromFrame(frame));
  }

  private async sendFirmware(
    firmware: Uint8Array,
    progressCallback?: FlashProgressCallback,
  ): Promise<void> {
    const packets: number[][] = [];
    for (let i = 0; i < firmware.length; i += Nrf52DfuFlasher.DFU_PACKET_MAX_SIZE) {
      packets.push(
        this.createHciPacketFromFrame([
          ...this.int32ToBytes(Nrf52DfuFlasher.DFU_DATA_PACKET),
          ...firmware.slice(i, i + Nrf52DfuFlasher.DFU_PACKET_MAX_SIZE),
        ]),
      );
    }

    progressCallback?.(0);

    const flashPageWriteTime =
      (Nrf52DfuFlasher.FLASH_PAGE_SIZE / 4) * Nrf52DfuFlasher.FLASH_WORD_WRITE_TIME;

    let lastProgressAt = Date.now();
    let stallInterval: ReturnType<typeof setInterval> | undefined;
    const signal = this.signal;
    let onAbort: (() => void) | undefined;

    try {
      await Promise.race([
        (async () => {
          for (let i = 0; i < packets.length; i++) {
            if (signal?.aborted) {
              throw new Error('NRF52_DFU_CANCELLED');
            }
            await this.sendPacket(packets[i]);
            await sleepMillis(flashPageWriteTime * 1000);
            lastProgressAt = Date.now();
            progressCallback?.(Math.floor(((i + 1) / packets.length) * 100));
          }

          await this.sendPacket(
            this.createHciPacketFromFrame([
              ...this.int32ToBytes(Nrf52DfuFlasher.DFU_STOP_DATA_PACKET),
            ]),
          );
        })(),
        new Promise<never>((_, reject) => {
          stallInterval = setInterval(() => {
            if (Date.now() - lastProgressAt >= NRF52_DFU_STALL_TIMEOUT_MS) {
              console.warn('mcL0838 [nrf52DfuFlasher] sendFirmware stalled — closing serial port');
              void closeSerialPortIfOpen(this.serialPort);
              reject(new Error('NRF52_DFU_STALLED'));
            }
          }, 2000);
        }),
        new Promise<never>((_, reject) => {
          if (!signal) return;
          onAbort = () => {
            void closeSerialPortIfOpen(this.serialPort);
            reject(new Error('NRF52_DFU_CANCELLED'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      if (stallInterval) {
        clearInterval(stallInterval);
      }
      if (onAbort) {
        signal?.removeEventListener('abort', onAbort);
      }
    }
  }

  private createSlipHeader(
    seq: number,
    dip: number,
    rp: number,
    pktType: number,
    pktLen: number,
  ): Uint8Array {
    const ints = [0, 0, 0, 0];
    ints[0] = seq | (((seq + 1) % 8) << 3) | (dip << 6) | (rp << 7);
    ints[1] = pktType | ((pktLen & 0x000f) << 4);
    ints[2] = (pktLen & 0x0ff0) >> 4;
    ints[3] = (~(ints[0] + ints[1] + ints[2]) + 1) & 0xff;
    return new Uint8Array(ints);
  }

  private int32ToBytes(num: number): number[] {
    return [
      num & 0x000000ff,
      (num & 0x0000ff00) >> 8,
      (num & 0x00ff0000) >> 16,
      (num & 0xff000000) >> 24,
    ];
  }

  private int16ToBytes(num: number): number[] {
    return [num & 0x00ff, (num & 0xff00) >> 8];
  }
}

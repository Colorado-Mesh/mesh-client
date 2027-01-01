// fallow-ignore-file unused-class-member -- the USB transports call these as a SerialPort
/** Test helper: a USB radio behind a serial port that behaves like the real one. */
import { WebSerialConnection } from '@liamcottle/meshcore.js';

/** Its port does not open twice, and does not close while a link still reads or writes it. */
export class UsbRadio extends EventTarget {
  state: 'closed' | 'opening' | 'open' = 'closed';
  /** How long the port takes to open. */
  openMs = 50;
  /** What the radio is asked for waits for this. */
  answer: Promise<void> = Promise.resolve();
  asked = 0;
  private reading: ReadableStream<Uint8Array> | null = null;
  private writing: WritableStream<Uint8Array> | null = null;
  private input: ReadableStreamDefaultController<Uint8Array> | null = null;

  constructor(
    readonly name: string,
    private readonly usbProductId: number,
  ) {
    super();
  }

  getInfo() {
    return { usbVendorId: 0x303a, usbProductId: this.usbProductId };
  }

  async open(): Promise<void> {
    if (this.state !== 'closed') {
      throw new DOMException('The port is already open.', 'InvalidStateError');
    }
    this.state = 'opening';
    await new Promise((resolve) => setTimeout(resolve, this.openMs));
    this.state = 'open';
  }

  get readable(): ReadableStream<Uint8Array> | null {
    if (this.state !== 'open') return null;
    this.reading ??= new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.input = controller;
      },
      cancel: () => {
        this.reading = null;
      },
    });
    return this.reading;
  }

  get writable(): WritableStream<Uint8Array> | null {
    if (this.state !== 'open') return null;
    this.writing ??= new WritableStream<Uint8Array>({
      abort: () => {
        this.writing = null;
      },
      close: () => {
        this.writing = null;
      },
    });
    return this.writing;
  }

  async close(): Promise<void> {
    if (this.state !== 'open') {
      throw new DOMException('The port is already closed.', 'InvalidStateError');
    }
    // Cancelling a locked stream fails, and then the port stays open.
    await this.reading?.cancel();
    await this.writing?.abort();
    this.reading = null;
    this.writing = null;
    this.state = 'closed';
  }

  setSignals(): Promise<void> {
    return Promise.resolve();
  }

  /** The cable is pulled. */
  unplug(): void {
    const input = this.input;
    this.input = null;
    this.reading = null;
    input?.error(new DOMException('The device has been lost.', 'NetworkError'));
    this.dispatchEvent(new Event('disconnect'));
  }

  /** The radio answers nothing until the returned function is called. */
  stopAnswering(): () => void {
    let resume!: () => void;
    this.answer = new Promise((resolve) => {
      resume = resolve;
    });
    return resume;
  }

  asPort(): SerialPort {
    return this as unknown as SerialPort;
  }
}

/** What meshcore.js makes of an open port. Its types leave out the argument. */
export function meshcoreUsbConnection(radio: UsbRadio): WebSerialConnection {
  const Connection = WebSerialConnection as unknown as new (port: UsbRadio) => WebSerialConnection;
  return new Connection(radio);
}

// fallow-ignore-file unused-class-member -- the USB transports call these as a SerialPort
/** Test helper: a USB radio behind a serial port that behaves like the real one. */
import { WebSerialConnection } from '@liamcottle/meshcore.js';

/** Its port does not open twice, and does not close while a link still reads or writes it. */
export class UsbRadio extends EventTarget {
  state: 'closed' | 'opening' | 'open' = 'closed';
  /** False from when the cable is pulled until the port opens again. */
  connected = true;
  /** How long the port takes to open. */
  openMs = 50;
  /** Its port does not open. */
  broken = false;
  /** What the radio is asked for waits for this. */
  answer: Promise<void> = Promise.resolve();
  asked = 0;
  /** Takes what the app writes to the port. */
  hear: (bytes: Uint8Array) => void = () => {};
  /** The only protocol it understands. It understands them all when this is null. */
  firmware: string | null = null;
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
    if (this.broken) {
      this.state = 'closed';
      throw new DOMException('Failed to open serial port.', 'NetworkError');
    }
    this.state = 'open';
    this.connected = true;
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
      write: (bytes) => {
        this.hear(bytes);
      },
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

  /** The app has given up its permission for the port. The user has to pick it again. */
  forgotten = false;

  /** That closes it. */
  async forget(): Promise<void> {
    this.forgotten = true;
    if (this.state === 'open') this.unplug();
    this.state = 'closed';
    return Promise.resolve();
  }

  setSignals(): Promise<void> {
    return Promise.resolve();
  }

  /** The cable is pulled. */
  unplug(): void {
    const input = this.input;
    this.input = null;
    this.reading = null;
    this.connected = false;
    input?.error(new DOMException('The device has been lost.', 'NetworkError'));
    this.dispatchEvent(new Event('disconnect'));
  }

  /** The radio sends this to the app. */
  send(bytes: Uint8Array): void {
    this.input?.enqueue(bytes);
  }

  /** The radio answers nothing until the returned function is called. */
  stopAnswering(): () => void {
    let resume!: () => void;
    this.answer = new Promise((resolve) => {
      resume = resolve;
    });
    return resume;
  }

  understands(protocol: string): boolean {
    return this.firmware === null || this.firmware === protocol;
  }

  asPort(): SerialPort {
    return this;
  }
}

/** What meshcore.js makes of an open port. Its types leave out the argument. */
export function meshcoreUsbConnection(radio: UsbRadio): WebSerialConnection {
  const Connection = WebSerialConnection as unknown as new (port: UsbRadio) => WebSerialConnection;
  return new Connection(radio);
}

import { createServer, type Socket } from 'node:net';

import { sanitizeForConsoleEcho } from '../../src/main/sanitize-log-message';

/** Local companion protocol fixture: real Electron TCP/SDK/DB path, no radio or RF. */
export async function startMeshcoreRadio(selfId = 171) {
  const sockets = new Set<Socket>();
  let acceptedConnections = 0;
  let listening = false;
  const commands: number[] = [];
  const channelCapacity = 40;
  let channels = ['Zulu', 'Alpha', 'Beta'];
  let rooms = ['Zulu Room', 'Alpha Room'];
  let failChannelRead = false;
  let stallContacts = false;
  const roomKeys = new Map<string, number>();
  let failChannelSave = false;
  let holdChannelSaves = false;
  const pendingSaves: (() => void)[] = [];
  const secrets = new Map<number, Buffer>();
  const text = (value: string, length: number) => {
    const bytes = Buffer.alloc(length);
    bytes.write(value, 0, length - 1);
    return bytes;
  };
  const u32 = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value);
    return bytes;
  };
  const publicKey = (id: number) => {
    const key = Buffer.alloc(32);
    key.writeUInt32LE(id);
    return key;
  };
  const self = Buffer.concat([
    Buffer.from([5, 1, 22, 22]),
    publicKey(selfId),
    Buffer.alloc(12),
    u32(902000000),
    u32(250000),
    Buffer.from([10, 5]),
    Buffer.from('Test Radio'),
  ]);
  const server = createServer((socket) => {
    acceptedConnections += 1;
    sockets.add(socket);
    socket.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code;
      if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED') return;
      console.error(
        '[meshcore-radio] unexpected socket error',
        sanitizeForConsoleEcho(err instanceof Error ? (err.stack ?? String(err)) : String(err)),
      );
    });
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    const send = (payload: Buffer) => {
      if (socket.destroyed || !socket.writable) return;
      const header = Buffer.from([0x3e, payload.length & 255, payload.length >> 8]);
      socket.write(Buffer.concat([header, payload]));
    };
    const receive = (command: Buffer) => {
      commands.push(command[0]);
      switch (command[0]) {
        case 1:
          send(self);
          break;
        case 22:
          send(
            Buffer.concat([
              Buffer.from([13, 14, 100, channelCapacity, 0, 0, 0, 0]),
              text('2026-10-27', 12),
              text('E2E Radio', 40),
              text('1.18.0', 20),
              Buffer.from([0, 0]),
            ]),
          );
          break;
        case 4:
          if (stallContacts) break;
          send(Buffer.concat([Buffer.from([2]), u32(rooms.length)]));
          for (const name of rooms) {
            if (!roomKeys.has(name)) roomKeys.set(name, 192 + roomKeys.size);
            send(
              Buffer.concat([
                Buffer.from([3]),
                publicKey(roomKeys.get(name)!),
                Buffer.from([3, 0, 0]),
                Buffer.alloc(64),
                text(name, 32),
                u32(Math.floor(Date.now() / 1000)),
                Buffer.alloc(8),
                u32(Math.floor(Date.now() / 1000)),
              ]),
            );
          }
          send(Buffer.concat([Buffer.from([4]), u32(0)]));
          break;
        case 31: {
          const index = command[1];
          if (failChannelRead) send(Buffer.from([1, 4]));
          else if (index >= channelCapacity) send(Buffer.from([1, 2]));
          else
            send(
              Buffer.concat([
                Buffer.from([18, index]),
                text(channels[index] ?? '', 32),
                secrets.get(index) ?? Buffer.alloc(16, channels[index] ? index + 1 : 0),
              ]),
            );
          break;
        }
        case 32: {
          const save = () => {
            if (failChannelSave) {
              send(Buffer.from([1, 4]));
              return;
            }
            const index = command[1];
            if (index >= channelCapacity) {
              send(Buffer.from([1, 2]));
              return;
            }
            const name = command.subarray(2, 34).toString().split('\0')[0];
            // splice, not an indexed write: CodeQL reads an index taken from socket bytes as a
            // remote property name. Unsaved slots below it read back as empty channels.
            while (channels.length < index) channels.push('');
            channels.splice(index, 1, name);
            secrets.set(index, Buffer.from(command.subarray(34, 50)));
            send(Buffer.from([0]));
          };
          if (holdChannelSaves) pendingSaves.push(save);
          else save();
          break;
        }
        case 23:
          send(Buffer.from([15])); // Test radio does not export identity secrets.
          break;
        case 26:
          send(
            Buffer.concat([
              Buffer.from([0x85, 0]),
              command.subarray(1, 7),
              u32(Math.floor(Date.now() / 1000)),
              Buffer.from([1, 7]),
            ]),
          );
          break;
        case 10:
          send(Buffer.from([10]));
          break;
        case 5:
          send(Buffer.concat([Buffer.from([9]), u32(Math.floor(Date.now() / 1000))]));
          break;
        case 20:
          send(Buffer.from([12, 0x68, 0x10]));
          break;
        case 59:
          send(Buffer.from([25, 0, 3]));
          break;
        case 64:
          send(Buffer.from([28]));
          break;
        case 56:
          send(
            Buffer.concat([
              Buffer.from([24, command[1]]),
              Buffer.alloc(command[1] === 0 ? 9 : command[1] === 1 ? 12 : 24),
            ]),
          );
          break;
        case 39:
          send(Buffer.from([1, 2]));
          break;
        default:
          send(Buffer.from([0]));
          break;
      }
    };
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, typeof data === 'string' ? Buffer.from(data) : data]);
      while (buffer.length >= 3) {
        const length = buffer.readUInt16LE(1);
        if (buffer.length < length + 3) break;
        const payload = buffer.subarray(3, length + 3);
        buffer = buffer.subarray(length + 3);
        receive(payload);
      }
    });
  });
  const listenOn = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        listening = true;
        resolve();
      });
    });
  await listenOn(0);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture failed to listen');
  const stopListening = async () => {
    if (!listening) return;
    listening = false;
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  };
  return {
    port: address.port,
    commands,
    /** Sockets accepted so far, across drops and restarts (reconnect assertions). */
    get acceptedConnections() {
      return acceptedConnections;
    },
    /** Live client sockets right now. */
    get openConnections() {
      return sockets.size;
    },
    /** Abruptly drop every client socket; the listener keeps accepting new connections. */
    dropConnections() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    /** Stop accepting (and drop clients) so a reconnect sees ECONNREFUSED until `resumeListening`. */
    async stopListening() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await stopListening();
    },
    /** Re-listen on the same port after `stopListening` (same-port restart). */
    async resumeListening() {
      if (listening) return;
      await listenOn(address.port);
    },
    receiveChannel: (channel: number, body: string, timestamp = Math.floor(Date.now() / 1000)) => {
      const payload = Buffer.concat([
        Buffer.from([8, channel, 0xff, 0]),
        u32(timestamp),
        Buffer.from(body),
      ]);
      const header = Buffer.from([0x3e, payload.length & 255, payload.length >> 8]);
      const frame = Buffer.concat([header, payload]);
      for (const socket of sockets) {
        if (!socket.destroyed && socket.writable) socket.write(frame);
      }
    },
    setChats: (nextChannels: string[], nextRooms: string[]) => {
      channels = [...nextChannels];
      secrets.clear();
      rooms = nextRooms;
    },
    setContactStall(stall: boolean) {
      stallContacts = stall;
    },
    setReadFailure: (value: boolean) => {
      failChannelRead = value;
    },
    setSaveFailure: (value: boolean) => {
      failChannelSave = value;
    },
    holdSaves: (value: boolean) => {
      holdChannelSaves = value;
      if (!value)
        pendingSaves.splice(0).forEach((save) => {
          save();
        });
    },
    getChannel: (index: number) => ({ name: channels[index], secret: secrets.get(index) }),
    /** Push an RF packet the radio "heard" (companion push 0x88: SNR x4, RSSI, raw bytes). */
    pushRxLog: (raw: Buffer, snr = 6, rssi = -80) => {
      const signal = Buffer.alloc(2);
      signal.writeInt8(Math.round(snr * 4), 0);
      signal.writeInt8(rssi, 1);
      const payload = Buffer.concat([Buffer.from([0x88]), signal, raw]);
      const header = Buffer.from([0x3e, payload.length & 255, payload.length >> 8]);
      const frame = Buffer.concat([header, payload]);
      for (const socket of sockets) {
        if (!socket.destroyed && socket.writable) socket.write(frame);
      }
    },
    /** Test-only: fire the accepted-socket error handler (log sanitization / swallow checks). */
    emitSocketErrorForTests(err: NodeJS.ErrnoException) {
      for (const socket of sockets) {
        socket.emit('error', err);
      }
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await stopListening();
    },
  };
}

// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
/** Ranged media access for quantlinks objects. Only verified plaintext reaches this layer. */

export type RangeFetch = (offset: number, length: number) => Promise<Uint8Array>;

/** Matches the object's independently verified chunk size. */
export const MEDIA_BLOCK = 256 * 1024;
const CACHE_BLOCKS = 32;
const HEADER_SCAN = 64 * 1024;
const WINDOW_SECONDS = 5;
/** Decoded PCM is many times larger than compressed audio. */
export const MAX_BUFFERED = { audio: 12 * 1024 * 1024, video: 32 * 1024 * 1024 };

/** Least-recently-used cache of verified blocks held in memory only. */
export class RangeCache {
  private readonly blocks = new Map<number, Promise<Uint8Array>>();

  constructor(
    readonly length: number,
    private readonly fetchRange: RangeFetch,
  ) {}

  clear(): void {
    this.blocks.clear();
  }

  private block(index: number): Promise<Uint8Array> {
    const held = this.blocks.get(index);
    if (held) {
      this.blocks.delete(index);
      this.blocks.set(index, held);
      return held;
    }
    const offset = index * MEDIA_BLOCK;
    const pending = this.fetchRange(offset, Math.min(MEDIA_BLOCK, this.length - offset));
    this.blocks.set(index, pending);
    // A failed block must be fetched again; the caller still sees the error.
    pending.catch(() => {
      // catch-no-log-ok the awaiting reader reports this failure
      if (this.blocks.get(index) === pending) this.blocks.delete(index);
    });
    for (const oldest of this.blocks.keys()) {
      if (this.blocks.size <= CACHE_BLOCKS) break;
      this.blocks.delete(oldest);
    }
    return pending;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const end = Math.min(this.length, offset + length);
    const out = new Uint8Array(Math.max(0, end - offset));
    const reads: Promise<void>[] = [];
    for (let index = Math.floor(offset / MEDIA_BLOCK); index * MEDIA_BLOCK < end; index++) {
      const base = index * MEDIA_BLOCK;
      reads.push(
        this.block(index).then((bytes) => {
          const from = Math.max(offset, base);
          const to = Math.min(end, base + MEDIA_BLOCK);
          if (bytes.length < to - base) throw new Error('short media range');
          out.set(bytes.subarray(from - base, to - base), from - offset);
        }),
      );
    }
    await Promise.all(reads);
    return out;
  }
}

export function mediaKind(mediaType: string): 'audio' | 'video' | null {
  const type = mediaType.toLowerCase();
  if (['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg', 'audio/ogg'].includes(type)) {
    return 'audio';
  }
  if (['audio/mp4', 'audio/aac', 'audio/flac', 'audio/webm'].includes(type)) return 'audio';
  if (['video/webm', 'video/mp4'].includes(type)) return 'video';
  return null;
}

export interface PcmWindow {
  sampleRate: number;
  channels: Float32Array<ArrayBuffer>[];
}

/** Audio that can start at any time without reading what precedes it. */
export interface SeekableAudio {
  duration: number;
  /** Decodes up to a few seconds from `seconds`. */
  window: (seconds: number) => Promise<PcmWindow>;
}

function ascii(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export async function openWav(cache: RangeCache): Promise<SeekableAudio | null> {
  const head = await cache.read(0, HEADER_SCAN);
  if (head.length < 12 || ascii(head, 0) !== 'RIFF' || ascii(head, 8) !== 'WAVE') return null;
  const data = view(head);
  let format: { tag: number; channels: number; rate: number; align: number; bits: number } | null =
    null;
  for (let at = 12; at + 8 <= head.length;) {
    const id = ascii(head, at);
    const size = data.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ' && size >= 16 && body + size <= head.length) {
      let tag = data.getUint16(body, true);
      if (tag === 0xfffe && size >= 26) tag = data.getUint16(body + 24, true);
      format = {
        tag,
        channels: data.getUint16(body + 2, true),
        rate: data.getUint32(body + 4, true),
        align: data.getUint16(body + 12, true),
        bits: data.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      if (!format) return null;
      const { tag, channels, rate, align, bits } = format;
      const supported = tag === 1 ? [8, 16, 24, 32].includes(bits) : tag === 3 && bits === 32;
      if (!supported || channels < 1 || channels > 2 || rate < 8000 || rate > 96000) return null;
      if (align !== (channels * bits) / 8) return null;
      const frames = Math.floor(Math.min(size, cache.length - body) / align);
      if (frames === 0) return null;
      const sample = (v: DataView, p: number): number => {
        if (tag === 3) return Number.isFinite(v.getFloat32(p, true)) ? v.getFloat32(p, true) : 0;
        if (bits === 8) return (v.getUint8(p) - 128) / 128;
        if (bits === 16) return v.getInt16(p, true) / 32768;
        if (bits === 24) return (v.getUint16(p, true) | (v.getInt8(p + 2) << 16)) / 8388608;
        return v.getInt32(p, true) / 2147483648;
      };
      return {
        duration: frames / rate,
        window: async (seconds) => {
          const first = Math.min(frames, Math.round(seconds * rate));
          const count = Math.min(frames - first, rate * WINDOW_SECONDS);
          const pcm = view(await cache.read(body + first * align, count * align));
          return {
            sampleRate: rate,
            channels: Array.from({ length: channels }, (_, channel) => {
              const out = new Float32Array(count);
              for (let i = 0; i < count; i++) {
                out[i] = sample(pcm, i * align + (channel * bits) / 8);
              }
              return out;
            }),
          };
        },
      };
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** Reads a whole object in order; used for containers that need all of it. */
export async function readAll(
  cache: RangeCache,
  live: () => boolean,
): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(cache.length);
  for (let at = 0; at < cache.length; at += MEDIA_BLOCK * 4) {
    if (!live()) throw new Error('media closed');
    out.set(await cache.read(at, MEDIA_BLOCK * 4), at);
  }
  return out;
}

export function decodedAudio(buffer: AudioBuffer): SeekableAudio {
  const sources = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
    buffer.getChannelData(i),
  );
  const rate = buffer.sampleRate;
  return {
    duration: buffer.duration,
    window: (seconds) => {
      const first = Math.round(seconds * rate);
      return Promise.resolve({
        sampleRate: rate,
        channels: sources.map((s) => s.slice(first, first + rate * WINDOW_SECONDS)),
      });
    },
  };
}

/** Plays a seekable source through Web Audio, keeping about one window ahead. */
export class WindowedPlayer {
  private context: AudioContext | null = null;
  private nodes: AudioBufferSourceNode[] = [];
  private generation = 0;
  private origin = 0;
  private startedAt = 0;
  private active = false;

  constructor(
    private readonly source: SeekableAudio,
    private readonly onChange: (playing: boolean, error?: unknown) => void,
  ) {}

  get position(): number {
    if (!this.active || !this.context) return this.origin;
    const elapsed = Math.max(0, this.context.currentTime - this.startedAt);
    return Math.min(this.source.duration, this.origin + elapsed);
  }

  get playing(): boolean {
    return this.active;
  }

  // fallow-ignore-next-line unused-class-member -- MediaPreview calls it through a union member
  pause(): void {
    this.origin = this.position;
    this.halt();
    this.onChange(false);
  }

  seek(seconds: number): void {
    const resume = this.active;
    this.halt();
    this.origin = Math.min(this.source.duration, Math.max(0, seconds));
    if (resume) this.play();
    else this.onChange(false);
  }

  play(): void {
    this.halt();
    if (this.origin >= this.source.duration) this.origin = 0;
    const context = (this.context ??= new AudioContext());
    this.active = true;
    this.startedAt = Number.POSITIVE_INFINITY;
    this.onChange(true);
    const run = this.generation;
    context
      .resume()
      .then(() => this.pump(context, run))
      .catch((err: unknown) => {
        console.debug('[quantlinksMedia] playback stopped', String(err));
        if (run !== this.generation) return;
        this.origin = this.position;
        this.halt();
        this.onChange(false, err);
      });
  }

  close(): void {
    this.halt();
    void this.context?.close();
    this.context = null;
  }

  private halt(): void {
    this.generation++;
    this.active = false;
    for (const node of this.nodes) {
      node.onended = null;
      node.stop();
    }
    this.nodes = [];
  }

  private async pump(context: AudioContext, run: number): Promise<void> {
    let at = this.origin;
    let when = 0;
    while (run === this.generation && at < this.source.duration - 0.05) {
      const pcm = await this.source.window(at);
      if (run !== this.generation) return;
      const frames = pcm.channels[0]?.length ?? 0;
      if (frames === 0) break;
      const buffer = context.createBuffer(pcm.channels.length, frames, pcm.sampleRate);
      pcm.channels.forEach((samples, index) => {
        buffer.copyToChannel(samples, index);
      });
      if (when < context.currentTime) {
        // Starting, or recovering from a stall: rebase the clock on what is audible now.
        this.origin = at;
        when = context.currentTime + 0.05;
        this.startedAt = when;
      }
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      node.onended = () => {
        this.nodes = this.nodes.filter((held) => held !== node);
      };
      node.start(when);
      this.nodes.push(node);
      when += buffer.duration;
      at += buffer.duration;
      await this.waitUntil(context, when - WINDOW_SECONDS / 2, run);
    }
    await this.waitUntil(context, when, run);
    if (run !== this.generation) return;
    this.halt();
    this.origin = this.source.duration;
    this.onChange(false);
  }

  private async waitUntil(context: AudioContext, when: number, run: number): Promise<void> {
    while (run === this.generation && context.currentTime < when) {
      const delay = Math.min(250, (when - context.currentTime) * 1000);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

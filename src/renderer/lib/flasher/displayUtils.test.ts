// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { rnodeDisplayBufferToPng } from './displayUtils';

function makeContext() {
  return {
    fillStyle: '',
    imageSmoothingEnabled: true,
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
}

function makeCanvas(
  context: ReturnType<typeof makeContext> | null,
  dataUrl = 'data:image/png;base64,ok',
) {
  return {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toDataURL: vi.fn(() => dataUrl),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rnodeDisplayBufferToPng', () => {
  it('splits display/status halves, draws set bits, and scales the merged canvas', () => {
    const contexts = [makeContext(), makeContext(), makeContext(), makeContext()];
    const canvases = contexts.map((context, index) => makeCanvas(context, `url-${index}`));
    let created = 0;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag !== 'canvas') throw new Error(`unexpected tag ${tag}`);
      return canvases[created++] as unknown as HTMLCanvasElement;
    });

    const buffer = new Array<number>(1024).fill(0);
    buffer[0] = 0b10000001;
    buffer[512] = 0b01000000;
    expect(rnodeDisplayBufferToPng(buffer)).toBe('url-3');

    expect(created).toBe(4);
    for (const canvas of canvases) {
      expect(canvas.width).toBeGreaterThan(0);
      expect(canvas.height).toBeGreaterThan(0);
    }
    expect(canvases[0]?.getContext).toHaveBeenCalledWith('2d');
    const displayFill = contexts[0].fillRect.mock.calls;
    expect(displayFill[0]).toEqual([0, 0, 64, 64]);
    expect(displayFill).toContainEqual([0, 0, 1, 1]);
    expect(displayFill).toContainEqual([7, 0, 1, 1]);
    const statusFill = contexts[1].fillRect.mock.calls;
    expect(statusFill).toContainEqual([1, 0, 1, 1]);
    expect(contexts[2].imageSmoothingEnabled).toBe(false);
    expect(contexts[2].drawImage).toHaveBeenCalledTimes(2);
    expect(contexts[3].drawImage).toHaveBeenCalledWith(canvases[2], 0, 0, 512, 256);
  });

  it('tolerates short buffers and missing canvas contexts', () => {
    const contexts = [makeContext(), makeContext(), makeContext(), makeContext()];
    const canvases = contexts.map((context) => makeCanvas(context));
    let created = 0;
    vi.spyOn(document, 'createElement').mockImplementation(
      () => canvases[created++] as unknown as HTMLCanvasElement,
    );

    expect(rnodeDisplayBufferToPng([])).toBe('data:image/png;base64,ok');
    expect(contexts[0].fillRect).not.toHaveBeenCalledWith(0, 0, 1, 1);

    for (const failingIndex of [0, 2, 3]) {
      created = 0;
      const failCanvases = contexts.map((context, index) =>
        makeCanvas(index === failingIndex ? null : context),
      );
      vi.spyOn(document, 'createElement').mockImplementation(
        () => failCanvases[created++] as unknown as HTMLCanvasElement,
      );
      expect(() => rnodeDisplayBufferToPng([1])).toThrow('Canvas 2D context unavailable');
    }
  });
});

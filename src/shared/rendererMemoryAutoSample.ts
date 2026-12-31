/** IPC channel for main-owned ~15 min renderer process memory samples. */
export const RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL = 'renderer-memory:auto-sample';

export interface RendererMemoryAutoSamplePayload {
  capturedAt: number;
  bytes: number;
  source: 'renderer-process';
  cpuPercent?: number;
}

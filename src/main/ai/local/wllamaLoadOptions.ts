import type { AiWllamaLoadOptions } from '../../../shared/ai-types';

/** Drop invalid wllama load options and incompatible combinations before sending to the renderer. */
export function normalizeWllamaLoadOptions(
  options: AiWllamaLoadOptions | undefined,
): AiWllamaLoadOptions | undefined {
  if (!options) return undefined;
  const out: AiWllamaLoadOptions = {};
  if (options.moeCpu === true) out.moeCpu = true;
  if (
    typeof options.moeCacheMib === 'number' &&
    Number.isFinite(options.moeCacheMib) &&
    options.moeCacheMib >= 0 &&
    options.moeCacheMib <= 4095
  ) {
    out.moeCacheMib = Math.floor(options.moeCacheMib);
  }
  if (options.moeDisk === true && out.moeCacheMib != null && out.moeCacheMib > 0) {
    out.moeDisk = true;
  }
  if (
    typeof options.nCtxCheckpoints === 'number' &&
    Number.isFinite(options.nCtxCheckpoints) &&
    options.nCtxCheckpoints >= 0
  ) {
    out.nCtxCheckpoints = Math.floor(options.nCtxCheckpoints);
  }
  if (
    typeof options.checkpointMinStep === 'number' &&
    Number.isFinite(options.checkpointMinStep) &&
    options.checkpointMinStep >= 0
  ) {
    out.checkpointMinStep = Math.floor(options.checkpointMinStep);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

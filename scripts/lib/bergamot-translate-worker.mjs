/**
 * Worker thread for `i18n-auto-translate.mjs`: translates one locale's keys, one string per
 * call, on its own single-threaded Bergamot WASM instance. Packs must already be installed
 * (the parent runs `ensurePacks`); this thread never downloads.
 *
 * workerData: { bundlePath, packDir, packId, localeDir, jobs: [{ key, text }], protectedTerms }
 * Messages to parent: { type: 'result', key, text } | { type: 'error', key, message } | { type: 'done' }
 */
import { parentPort, workerData } from 'node:worker_threads';

import {
  normalizeMachineTranslation,
  restorePlaceholders,
  stripPlaceholders,
} from '../i18n-auto-translate-lib.mjs';
import { createPackManager, createTranslator, loadRuntimeLib } from './bergamot-runtime.mjs';

const { bundlePath, packDir, packId, localeDir, jobs, protectedTerms } = workerData;

const lib = loadRuntimeLib(bundlePath);
const translator = createTranslator(lib, createPackManager(lib, packDir));

try {
  for (const { key, text } of jobs) {
    try {
      const { stripped, placeholders, underscores } = stripPlaceholders(text, protectedTerms);
      const raw = await translator.translate(packId, stripped);
      parentPort.postMessage({
        type: 'result',
        key,
        text: normalizeMachineTranslation(
          restorePlaceholders(raw, placeholders, underscores),
          localeDir,
        ),
      });
    } catch (err) {
      parentPort.postMessage({
        type: 'error',
        key,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
} finally {
  translator.dispose();
}
parentPort.postMessage({ type: 'done' });

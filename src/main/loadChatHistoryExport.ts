import { createRequire } from 'node:module';
import path from 'node:path';

import type * as ChatHistoryExportMod from './chat-history-export';
import {
  formatChatHistoryExport as formatImpl,
  loadChatHistoryRows as loadImpl,
  parseChatHistoryExportRequest as parseImpl,
} from './chat-history-export';

const requireFromHere = createRequire(__filename);

interface Mod {
  formatChatHistoryExport: typeof ChatHistoryExportMod.formatChatHistoryExport;
  loadChatHistoryRows: typeof ChatHistoryExportMod.loadChatHistoryRows;
  parseChatHistoryExportRequest: typeof ChatHistoryExportMod.parseChatHistoryExportRequest;
}

let cached: Mod | undefined;

/**
 * Production loads sibling `chat-history-export.js` (out of measured index.js).
 * Vitest uses the TypeScript bindings; `process.env.VITEST` is defined away in prod esbuild so
 * the static imports are tree-shaken out of measured `index.js`.
 */
function loadChatHistoryExportMod(): Mod {
  if (cached) return cached;
  // fallow-ignore-next-line test-only-branch -- Vitest uses TS bindings; production esbuild defines this away
  if (process.env.VITEST) {
    cached = {
      formatChatHistoryExport: formatImpl,
      loadChatHistoryRows: loadImpl,
      parseChatHistoryExportRequest: parseImpl,
    };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'chat-history-export.js')) as Mod;
  return cached;
}

export const loadChatHistoryRows = ((...args) =>
  loadChatHistoryExportMod().loadChatHistoryRows(...args)) as typeof loadImpl;

export const formatChatHistoryExport = ((...args) =>
  loadChatHistoryExportMod().formatChatHistoryExport(...args)) as typeof formatImpl;

export const parseChatHistoryExportRequest = ((...args) =>
  loadChatHistoryExportMod().parseChatHistoryExportRequest(...args)) as typeof parseImpl;

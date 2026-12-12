import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PinnedCustomXyzFetchDeps } from './pinned-custom-tile-fetch';
import type * as PmtilesServiceModule from './pmtiles-service';

type PmtilesService = typeof PmtilesServiceModule;

let modulePromise: Promise<PmtilesService> | null = null;

/**
 * Load the PMTiles reader lazily. Production ships it as the sibling `pmtiles-service.js`
 * (outside the measured main bundle); tests import the TypeScript module directly.
 */
function loadPmtilesService(): Promise<PmtilesService> {
  modulePromise ??=
    // fallow-ignore-next-line test-only-branch -- mirrors the index/beacon lazy-load pattern
    (
      process.env.VITEST
        ? import('./pmtiles-service')
        : import(pathToFileURL(path.join(__dirname, 'pmtiles-service.js')).href)
    ) as Promise<PmtilesService>;
  return modulePromise;
}

export async function inspectPmtilesFile(
  filePath: string,
): Promise<PmtilesServiceModule.PmtilesInspection> {
  return (await loadPmtilesService()).inspectPmtilesFile(filePath);
}

export async function readPmtilesTile(
  filePath: string,
  z: number,
  x: number,
  y: number,
): Promise<Buffer | null> {
  return (await loadPmtilesService()).readPmtilesTile(filePath, z, x, y);
}

export async function closePmtilesFile(filePath: string): Promise<void> {
  return (await loadPmtilesService()).closePmtilesFile(filePath);
}

export async function fetchPinnedCustomXyzTile(
  tileUrl: string,
  host: string,
  userAgent: string,
  signal: AbortSignal,
  deps?: PinnedCustomXyzFetchDeps,
): Promise<Buffer | null> {
  return (await loadPmtilesService()).fetchPinnedCustomXyzTile(
    tileUrl,
    host,
    userAgent,
    signal,
    deps,
  );
}

export async function disposePmtilesReader(): Promise<void> {
  if (!modulePromise) return;
  const service = await modulePromise;
  await service.disposePmtilesReader();
}
